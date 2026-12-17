import { statSync } from "node:fs";
import { win32 as path } from "node:path";
import { gzipSync } from "node:zlib";
import { readRuntime } from "./runtime.js";
import {
  encodeConfig,
  hasControlCharacters,
  registeredConfig,
  serviceName,
  windowsControlDirectory,
  windowsLogPath,
} from "./shared.js";
import type { ServiceManager, ServiceRegistration, Zone } from "./shared.js";

const helperName = "aireq-service.exe";

const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$name = $env:AIREQ_SCM_NAME
if ($name -cnotin @('aireq-yellow', 'aireq-red')) { throw 'Invalid AIReq service name.' }
$filter = "Name='$name'"

function Get-Registration {
    Get-CimInstance -ClassName Win32_Service -Filter $filter
}

function Assert-Registration {
    $registration = Get-Registration
    if ($null -eq $registration -or $registration.PathName -cne $env:AIREQ_SCM_IMAGE) {
        throw "The managed registration for $name changed; refusing to modify it."
    }
}

function Get-AccountSid([string] $account) {
    if ($account.StartsWith('.\')) { $account = "$env:COMPUTERNAME\$($account.Substring(2))" }
    ([System.Security.Principal.NTAccount]::new($account)).Translate([System.Security.Principal.SecurityIdentifier]).Value
}

$trustedOwners = @('S-1-5-18', 'S-1-5-32-544',
    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')

function Assert-ProtectedPath([string] $path, [int] $unsafeRights, [string[]] $trusted) {
    $entry = Get-Item -LiteralPath $path -Force
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Service configuration and control paths must not contain reparse points: $path"
    }
    $acl = Get-Acl -LiteralPath $path
    if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -notin $trusted) {
        throw "Service path is not owned by a trusted administrator: $path"
    }
    foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and
            -not ($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -and
            ($rule.FileSystemRights -band $unsafeRights) -and $rule.IdentityReference.Value -notin $trusted) {
            throw "An untrusted principal can modify or replace service path $path."
        }
    }
}

function Assert-ConfigFile([string] $path) {
    # Only administrators can edit the file or create replacements in its immediate directory.
    # Higher ancestors may allow creating siblings, but not deleting/renaming our existing path.
    $write = [int]([System.Security.AccessControl.FileSystemRights]::Modify) -band (-bnot 131241)
    $replace = 0x0D0040 # DELETE, DELETE_CHILD, WRITE_DAC, WRITE_OWNER
    $installer = $env:AIREQ_SCM_INSTALLER
    $trusted = @($trustedOwners)
    if ($installer) { $trusted += $installer }
    Assert-ProtectedPath $path ($write -bor $replace) $trusted
    $parent = [IO.Path]::GetDirectoryName($path)
    Assert-ProtectedPath $parent ($write -bor $replace) $trusted
    for ($parent = [IO.Path]::GetDirectoryName($parent); $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
        Assert-ProtectedPath $parent $replace $trusted
    }
}

function Set-ControlDirectory([string] $path, [string] $sid) {
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $admins = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $acl.SetOwner($admins)
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    foreach ($owner in @('S-1-5-18', 'S-1-5-32-544')) {
        $identity = [System.Security.Principal.SecurityIdentifier]::new($owner)
        $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', $inherit, 'None', 'Allow'))
    }
    $users = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-11')
    $account = [System.Security.Principal.SecurityIdentifier]::new($sid)
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($users, 'ReadAndExecute', 'None', 'None', 'Allow'))
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($users, 'ReadAndExecute', 'ObjectInherit', 'InheritOnly', 'Allow'))
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($account, 'CreateFiles', 'None', 'None', 'Allow'))
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($account, 'Modify', 'ObjectInherit', 'InheritOnly', 'Allow'))
    # ProgramData may permit adding siblings. Check that it cannot be replaced
    # and that other users cannot remove objects from it.
    for ($parent = [IO.Path]::GetDirectoryName($path); $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
        Assert-ProtectedPath $parent 0x0D0040 $trustedOwners
    }
    [IO.Directory]::CreateDirectory($path, $acl) | Out-Null
    Assert-ProtectedPath $path 0x0D0154 $trustedOwners
    Set-Acl -LiteralPath $path -AclObject $acl
    $log = Join-Path $path 'startup.log'
    foreach ($target in @((Join-Path $path 'runtime.json'), $log)) {
        if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
    }
    $fileAcl = [System.Security.AccessControl.FileSecurity]::new()
    $fileAcl.SetAccessRuleProtection($true, $false)
    foreach ($owner in @('S-1-5-18', 'S-1-5-32-544', $sid)) {
        $identity = [System.Security.Principal.SecurityIdentifier]::new($owner)
        $rights = if ($owner -eq $sid) { 'ReadAndExecute, Write' } else { 'FullControl' }
        $fileAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($identity, $rights, 'Allow'))
    }
    [IO.FileStream]::new($log, 'CreateNew', 'FullControl', 'None', 4096, 'None', $fileAcl).Dispose()
}

function Test-ServiceAccess($credential) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class AireqServiceAccess {
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool LogonUser(string user, string domain, string password, int type, int provider, out IntPtr token);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr token);

    public static void Check(string user, string domain, string password, string config, string helper, string executable, string data, string workspace) {
        IntPtr token;
        if (!LogonUser(user, domain, password, 5, 0, out token))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot log on as a service using the selected credentials; check Log on as a service rights and the password.");
        try {
            using (var identity = new WindowsIdentity(token))
            using (identity.Impersonate()) {
                if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new InvalidOperationException("Choose a non-administrator service account.");
                foreach (string path in new string[] { config, helper, executable }) {
                    using (File.OpenRead(path)) {}
                }
                foreach (string directory in new string[] { data, workspace }) {
                    using (var entries = Directory.EnumerateFileSystemEntries(directory).GetEnumerator()) {
                        entries.MoveNext();
                    }
                    string path = Path.Combine(directory, ".aireq-access-" + Guid.NewGuid().ToString("N"));
                    using (new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) {}
                }
            }
        } finally { CloseHandle(token); }
    }
}
'@
    $secret = $credential.GetNetworkCredential()
    [AireqServiceAccess]::Check($secret.UserName, $secret.Domain, $secret.Password,
        $env:AIREQ_SCM_CONFIG, $env:AIREQ_SCM_HELPER, $env:AIREQ_SCM_EXECUTABLE, $env:AIREQ_SCM_DATA, $env:AIREQ_SCM_WORKSPACE)
}

function Wait-ServiceState($controller, [string] $target, [string] $pending) {
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    do {
        $controller.Refresh()
        $state = [string] $controller.Status
        if ($state -eq $target) { return }
        if ($state -ne $pending) {
            $registration = Get-Registration
            throw "$name reached $state instead of $target (SCM exit code $($registration.ExitCode); see the service log)."
        }
        Start-Sleep -Milliseconds 200
    } while ($timer.Elapsed.TotalSeconds -lt 40)
    throw "Timed out waiting for $name to reach $target (last state: $state)."
}

function Invoke-Sc([string] $command) {
    $result = & "$env:SystemRoot\System32\sc.exe" $command $name
    $code = $LASTEXITCODE
    if ($code -ne 0) { throw "sc.exe $command $name failed (exit $code): $($result -join ' ')" }
}

function Stop-ManagedService {
    Assert-Registration
    $controller = Get-Service -Name $name
    try {
        if ($controller.Status -eq 'StartPending') {
            $timer = [System.Diagnostics.Stopwatch]::StartNew()
            do {
                Start-Sleep -Milliseconds 200
                $controller.Refresh()
            } while ($controller.Status -eq 'StartPending' -and $timer.Elapsed.TotalSeconds -lt 40)
            if ($controller.Status -eq 'StartPending') { throw "Timed out waiting for $name to leave StartPending." }
        }
        if ($controller.Status -eq 'Stopped') { return }
        if ($controller.Status -ne 'StopPending') {
            Assert-Registration
            Invoke-Sc 'stop'
        }
        Wait-ServiceState $controller 'Stopped' 'StopPending'
    } finally { $controller.Dispose() }
}

try {
    switch ($env:AIREQ_SCM_ACTION) {
        'inspect' {
            $registration = Get-Registration
            if ($null -ne $registration) {
                $json = $registration | Select-Object PathName, StartName, State, StartMode, ExitCode, ProcessId | ConvertTo-Json -Compress
                [Console]::WriteLine($json)
            }
        }
        'account' { [Console]::WriteLine((Get-AccountSid $env:AIREQ_SCM_ACCOUNT)) }
        'install' {
            if ($null -ne (Get-Registration)) { throw "Service $name already exists; refusing to replace it." }
            if (-not (Test-Path -LiteralPath $env:AIREQ_SCM_HELPER -PathType Leaf)) {
                throw "Service helper not found: $env:AIREQ_SCM_HELPER"
            }
            $account = $env:AIREQ_SCM_ACCOUNT
            if ($account -match '^(?:NT AUTHORITY\\|NT SERVICE\\|BUILTIN\\)' -or $account -eq 'LocalSystem') {
                throw 'Choose an existing regular Windows service account, not a built-in identity.'
            }
            $sid = Get-AccountSid $account
            if ($sid -ne $env:AIREQ_SCM_SID) { throw 'The selected service account changed.' }
            if ($sid -notmatch '^S-1-5-21(?:-\d+){3}-(\d{4,})$') {
                throw 'Choose an existing regular local or domain Windows service account, not a built-in identity.'
            }
            $user = Get-CimInstance -ClassName Win32_UserAccount -Filter "SID='$sid'"
            if ($null -eq $user -or $user.Disabled) { throw "Windows service account $account is not an enabled user." }
            $canonicalAccount = "$($user.Domain)\$($user.Name)"
            $credential = Get-Credential -UserName $canonicalAccount -Message "Enter the password for the Windows service account for $name."
            if ($null -eq $credential) { throw 'Service account credential entry was cancelled.' }
            if ((Get-AccountSid $credential.UserName) -ne $sid) { throw 'Credential user does not match the selected service account.' }
            $credential = [System.Management.Automation.PSCredential]::new($canonicalAccount, $credential.Password)
            $env:AIREQ_SCM_INSTALLER = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            Assert-ConfigFile $env:AIREQ_SCM_CONFIG
            Test-ServiceAccess $credential
            Set-ControlDirectory $env:AIREQ_SCM_CONTROL $sid
            New-Service -Name $name -BinaryPathName $env:AIREQ_SCM_IMAGE -StartupType Automatic -Credential $credential | Out-Null
            $registration = Get-Registration
            if ($null -eq $registration -or $registration.PathName -cne $env:AIREQ_SCM_IMAGE -or $registration.StartMode -ne 'Auto') {
                throw "Service $name was created but its automatic registration could not be confirmed."
            }
        }
        'start' {
            Assert-Registration
            $controller = Get-Service -Name $name
            try {
                if ($controller.Status -eq 'StopPending') { Wait-ServiceState $controller 'Stopped' 'StopPending' }
                if ($controller.Status -eq 'Running') { break }
                if ($controller.Status -ne 'StartPending') { $controller.Start() }
                Wait-ServiceState $controller 'Running' 'StartPending'
            } finally { $controller.Dispose() }
        }
        'stop' { Stop-ManagedService }
        'uninstall' {
            Stop-ManagedService
            Assert-Registration
            if ((Get-Registration).State -ne 'Stopped') { throw "Service $name started again; refusing to delete it while active." }
            Invoke-Sc 'delete'
            $timer = [System.Diagnostics.Stopwatch]::StartNew()
            do {
                if ($null -eq (Get-Registration)) { break }
                Start-Sleep -Milliseconds 200
            } while ($timer.Elapsed.TotalSeconds -lt 15)
            if ($null -ne (Get-Registration)) { throw "Service $name is still registered after deletion; close programs holding it open." }
        }
        default { throw 'Invalid AIReq SCM operation.' }
    }
} catch {
    $messages = @($_.Exception.Message, $_.Exception.GetBaseException().Message) | Select-Object -Unique
    [Console]::Error.WriteLine(($messages -join ' '))
    exit 1
}
`;

let encodedCommand: string | undefined;

type Action = "account" | "inspect" | "install" | "start" | "stop" | "uninstall";

async function powershell(
  action: Action,
  zone: Zone,
  parameters?: Record<string, string>,
): Promise<string> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("SystemRoot is required to locate Windows PowerShell");
  // A UTF-16 -EncodedCommand containing the whole script exceeds the Windows command-line limit.
  encodedCommand ??= Buffer.from(
    `
$bytes = [Convert]::FromBase64String('${gzipSync(script).toString("base64")}')
$stream = [IO.MemoryStream]::new($bytes)
$gzip = [IO.Compression.GZipStream]::new($stream, [IO.Compression.CompressionMode]::Decompress)
$reader = [IO.StreamReader]::new($gzip)
& ([scriptblock]::Create($reader.ReadToEnd()))
`,
    "utf16le",
  ).toString("base64");
  const interactive = action === "install";
  const command = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = Bun.spawn(
    [
      command,
      "-NoLogo",
      "-NoProfile",
      ...(interactive ? [] : ["-NonInteractive"]),
      "-EncodedCommand",
      encodedCommand,
    ],
    {
      env: {
        ...process.env,
        ...parameters,
        AIREQ_SCM_ACTION: action,
        AIREQ_SCM_NAME: serviceName(zone),
      },
      stdin: interactive ? "inherit" : "ignore",
      stdout: interactive ? "inherit" : "pipe",
      stderr: interactive ? "inherit" : "pipe",
      windowsHide: !interactive,
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    child.stdout ? new Response(child.stdout).text() : "",
    child.stderr ? new Response(child.stderr).text() : "",
  ]);
  if (code !== 0)
    throw new Error(
      `${serviceName(zone)}: SCM ${action} failed (PowerShell exit ${code})${stderr.trim() ? `: ${stderr.trim()}` : ""}`,
    );
  return stdout.trim();
}

type WindowsRegistration = {
  PathName: string;
  StartName: string;
  State: string;
  StartMode: string;
  ExitCode: number;
  ProcessId: number;
};

function absoluteWindowsPath(value: string): boolean {
  return (
    path.isAbsolute(value) &&
    path.parse(value).root.length > 1 &&
    !value.includes('"') &&
    !hasControlCharacters(value)
  );
}

async function readRegistration(
  zone: Zone,
): Promise<{ image: string; registration: ServiceRegistration } | undefined> {
  const result = await powershell("inspect", zone);
  if (!result) return undefined;
  const service = JSON.parse(result) as WindowsRegistration;
  const match =
    /^"([^"]+)" (aireq-(?:yellow|red)) --managed-run ([A-Za-z0-9_-]+) (?:"([^"]+)"|(S-1-5-21(?:-\d+){4}))$/.exec(
      service.PathName,
    );
  if (
    match &&
    match[2] === serviceName(zone) &&
    absoluteWindowsPath(match[1]!) &&
    path.basename(match[1]!).toLowerCase() === helperName
  ) {
    const config = registeredConfig(`--managed-run ${match[3]}`, zone);
    if (
      config.configPath !== undefined
        ? config.sid !== undefined && match[5] === config.sid
        : match[4] && absoluteWindowsPath(match[4]) && match[4] === windowsLogPath(config.dataDir)
    ) {
      const state =
        service.State === "Running"
          ? "running"
          : service.State === "Start Pending"
            ? "starting"
            : service.State === "Stop Pending"
              ? "stopping"
              : service.State === "Stopped" && service.ExitCode === 0
                ? "stopped"
                : "failed";
      const runtime =
        config.configPath !== undefined && (service.ProcessId > 0 || state === "starting")
          ? await readRuntime(config, service.ProcessId)
          : undefined;
      return {
        image: service.PathName,
        registration: {
          config:
            config.configPath === undefined ? { ...config, account: service.StartName } : config,
          runtime,
          state,
          enabled: service.StartMode === "Auto",
        },
      };
    }
  }
  throw new Error(
    `Service ${serviceName(zone)} is not a managed AIReq registration; refusing to modify it`,
  );
}

async function changeRegistration(
  action: "start" | "stop" | "uninstall",
  zone: Zone,
): Promise<void> {
  const service = await readRegistration(zone);
  if (!service) throw new Error(`Service ${serviceName(zone)} is not installed`);
  await powershell(action, zone, { AIREQ_SCM_IMAGE: service.image });
}

export const windowsManager: ServiceManager = {
  async inspect(zone) {
    return (await readRegistration(zone))?.registration;
  },
  async install(config, executable, runtime) {
    const helper = path.join(path.dirname(executable), helperName);
    if (!absoluteWindowsPath(helper)) throw new Error("Windows 服务宿主需要绝对路径。");
    if (!statSync(helper, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Windows service helper missing from the offline package: ${helper}`);
    }
    const sid = await powershell("account", config.zone, { AIREQ_SCM_ACCOUNT: config.account });
    if (!/^S-1-5-21(?:-\d+){3}-\d{4,}$/.test(sid))
      throw new Error("服务需要已存在的非内置 Windows 本地或域账号。");
    const image = `"${helper}" ${serviceName(config.zone)} --managed-run ${encodeConfig({ ...config, sid })} ${sid}`;
    await powershell("install", config.zone, {
      AIREQ_SCM_ACCOUNT: config.account,
      AIREQ_SCM_SID: sid,
      AIREQ_SCM_HELPER: helper,
      AIREQ_SCM_EXECUTABLE: executable,
      AIREQ_SCM_IMAGE: image,
      AIREQ_SCM_CONFIG: config.configPath,
      AIREQ_SCM_DATA: runtime.root,
      AIREQ_SCM_WORKSPACE: runtime.workspace,
      AIREQ_SCM_CONTROL: windowsControlDirectory(config.zone),
    });
  },
  start: (zone) => changeRegistration("start", zone),
  stop: (zone) => changeRegistration("stop", zone),
  uninstall: (zone) => changeRegistration("uninstall", zone),
};
