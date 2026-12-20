import { dlopen, FFIType } from "bun:ffi";

// An anonymous Windows job owns each backend generation and its descendants. The
// supervisor alone owns the job handle, so a crash or logoff cannot leave writers.
const kernel = () => dlopen("kernel32.dll", {
  CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.bool },
  AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
  OpenProcess: { args: [FFIType.u32, FFIType.bool, FFIType.u32], returns: FFIType.ptr },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
  GetLastError: { args: [], returns: FFIType.u32 },
});

export function bindWindowsWorker(pid: number): () => void {
  const library = kernel();
  const { CreateJobObjectW, SetInformationJobObject, AssignProcessToJobObject, OpenProcess, CloseHandle, GetLastError } = library.symbols;
  let job: ReturnType<typeof CreateJobObjectW> = null;
  try {
    job = CreateJobObjectW(null, null);
    if (!job) throw new Error(`无法创建后台进程组 (Windows ${GetLastError()})。`);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION for Windows x64; LimitFlags is at offset 16.
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(0x2000 /* JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE */, 16);
    if (!SetInformationJobObject(job, 9 /* JobObjectExtendedLimitInformation */, limits, limits.byteLength)) {
      throw new Error(`无法设置后台进程组退出策略 (Windows ${GetLastError()})。`);
    }
    const worker = OpenProcess(0x0100 | 0x0001 /* PROCESS_SET_QUOTA | PROCESS_TERMINATE */, false, pid);
    if (!worker) throw new Error(`无法打开后台工作进程 (Windows ${GetLastError()})。`);
    try {
      if (!AssignProcessToJobObject(job, worker)) throw new Error(`无法绑定后台进程组 (Windows ${GetLastError()})。`);
    } finally { CloseHandle(worker); }
  } catch (error) {
    if (job) CloseHandle(job);
    library.close();
    throw error;
  }
  const owned = job;
  return () => {
    CloseHandle(owned);
    library.close();
  };
}
