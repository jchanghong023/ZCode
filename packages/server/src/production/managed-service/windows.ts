import { statSync } from "node:fs";
import { win32 as path } from "node:path";
import {
  encodeConfig,
  hasControlCharacters,
  registeredConfig,
  serviceName,
  windowsLogPath,
} from "./shared.js";
import type { ManagedConfig, ServiceManager, ServiceRegistration, Zone } from "./shared.js";

const helperName = "aireq-service.exe";

const script = Buffer.from(
  String.raw`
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
                $json = $registration | Select-Object PathName, StartName, State, StartMode, ExitCode | ConvertTo-Json -Compress
                [Console]::WriteLine($json)
            }
        }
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
`,
  "utf16le",
).toString("base64");

type Action = "inspect" | "install" | "start" | "stop" | "uninstall";

async function powershell(
  action: Action,
  zone: Zone,
  parameters?: Record<string, string>,
): Promise<string> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("SystemRoot is required to locate Windows PowerShell");
  const interactive = action === "install";
  const command = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = Bun.spawn(
    [
      command,
      "-NoLogo",
      "-NoProfile",
      ...(interactive ? [] : ["-NonInteractive"]),
      "-EncodedCommand",
      script,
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
  const match = /^"([^"]+)" (aireq-(?:yellow|red)) --managed-run ([A-Za-z0-9_-]+) "([^"]+)"$/.exec(
    service.PathName,
  );
  if (
    match &&
    match[2] === serviceName(zone) &&
    absoluteWindowsPath(match[1]!) &&
    path.basename(match[1]!).toLowerCase() === helperName
  ) {
    const config = registeredConfig(`--managed-run ${match[3]}`, zone);
    if (absoluteWindowsPath(match[4]!) && match[4] === windowsLogPath(config.dataDir)) {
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
      return {
        image: service.PathName,
        registration: {
          config: { ...config, account: service.StartName },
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
  async install(config: ManagedConfig, executable: string) {
    const helper = path.join(path.dirname(executable), helperName);
    const log = windowsLogPath(config.dataDir);
    if (!absoluteWindowsPath(helper) || !absoluteWindowsPath(log)) {
      throw new Error("Windows service helper and log must have absolute Windows paths");
    }
    if (!statSync(helper, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Windows service helper missing from the offline package: ${helper}`);
    }
    const image = `"${helper}" ${serviceName(config.zone)} --managed-run ${encodeConfig(config)} "${log}"`;
    await powershell("install", config.zone, {
      AIREQ_SCM_ACCOUNT: config.account,
      AIREQ_SCM_HELPER: helper,
      AIREQ_SCM_IMAGE: image,
    });
  },
  start: (zone) => changeRegistration("start", zone),
  stop: (zone) => changeRegistration("stop", zone),
  uninstall: (zone) => changeRegistration("uninstall", zone),
};
