# Starts Blender for one 3D scene inside a Windows AppContainer, the sandbox Windows uses for Store apps.
#   -Job <sandbox.json>  {exe, commandLine, cwd, read: [folders], write: [folders]}: run it and exit with its code.
#   -Check               start a sealed `cmd /c exit 0` and exit 0 when the sandbox works on this PC.
# Every run gets a container of its own, given no capabilities, so it has no network. It can open only files granted
# to it (Blender's folder and the kit read-only, the shot's folder writable) plus what Windows lets every app
# container read (system files); the grants and the container are removed when the run ends, so no later run can
# reach an earlier shot. Blender runs in a job that allows one process (it can't start another program) and that ends
# Blender when this script ends, so stopping the studio's run stops the render. It inherits only the standard
# input, output and error handles, so Blender's output reaches the studio and nothing else of this script's does.
param([string]$Job, [switch]$Check)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class KinomendSandbox {
  [StructLayout(LayoutKind.Sequential)]
  struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
  static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr caps, uint count, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
  static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
  static extern int DeleteAppContainerProfile(string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr text);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
  [DllImport("kernel32.dll")]
  static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref STARTUPINFOEX startup, out PROCESS_INFORMATION info);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint length);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr GetStdHandle(int which);

  const int AlreadyExists = unchecked((int)0x800700B7);
  const uint SecurityCapabilities = 0x00020009;      // PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES
  const uint HandleList = 0x00020002;                // PROC_THREAD_ATTRIBUTE_HANDLE_LIST
  const uint HandleFlagInherit = 0x1;
  const uint KillOnJobClose = 0x2000, ActiveProcess = 0x8, DieOnUnhandledException = 0x400;
  const uint ExtendedStartupInfo = 0x00080000, Suspended = 0x4, NoWindow = 0x08000000;

  /// Makes the container for one run and returns its SID as text (S-1-15-2-...).
  public static string Sid(string name) {
    IntPtr sid;
    int hr = CreateAppContainerProfile(name, "Kinomend 3D scene", "Renders one 3D film scene with no network and no access to your files.", IntPtr.Zero, 0, out sid);
    if (hr == AlreadyExists) hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
    if (hr != 0) throw new Win32Exception(hr);
    IntPtr text;
    if (!ConvertSidToStringSid(sid, out text)) throw new Win32Exception();
    return Marshal.PtrToStringUni(text);
  }

  /// Removes the run's container.
  public static void Delete(string name) { DeleteAppContainerProfile(name); }

  /// Runs one program in the container and its job, waits, and returns its exit code.
  public static int Run(string name, string exe, string commandLine, string directory) {
    IntPtr sid;
    int hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
    if (hr != 0) throw new Win32Exception(hr);
    var caps = new SECURITY_CAPABILITIES { AppContainerSid = sid, Capabilities = IntPtr.Zero, CapabilityCount = 0 };
    IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(caps));
    Marshal.StructureToPtr(caps, capsPtr, false);

    // Only the standard handles are passed on (each once: output and error are often the same pipe).
    var std = new System.Collections.Generic.List<IntPtr>();
    foreach (int which in new[] { -10, -11, -12 }) {
      IntPtr h = GetStdHandle(which);
      if (h != IntPtr.Zero && h != (IntPtr)(-1) && !std.Contains(h) && SetHandleInformation(h, HandleFlagInherit, HandleFlagInherit)) std.Add(h);
    }
    IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * Math.Max(1, std.Count));
    for (int i = 0; i < std.Count; i++) Marshal.WriteIntPtr(handles, i * IntPtr.Size, std[i]);

    IntPtr size = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
    IntPtr list = Marshal.AllocHGlobal(size);
    if (!InitializeProcThreadAttributeList(list, 2, 0, ref size)) throw new Win32Exception();
    if (!UpdateProcThreadAttribute(list, 0, (IntPtr)SecurityCapabilities, capsPtr, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
    if (std.Count > 0 && !UpdateProcThreadAttribute(list, 0, (IntPtr)HandleList, handles, (IntPtr)(IntPtr.Size * std.Count), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();

    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Win32Exception();
    var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    limits.Basic.LimitFlags = KillOnJobClose | ActiveProcess | DieOnUnhandledException;
    limits.Basic.ActiveProcessLimit = 1;
    if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) throw new Win32Exception();

    var startup = new STARTUPINFOEX();
    startup.StartupInfo.cb = Marshal.SizeOf(startup);
    startup.StartupInfo.dwFlags = 0x100;              // STARTF_USESTDHANDLES: Blender writes to our output
    startup.StartupInfo.hStdInput = GetStdHandle(-10);
    startup.StartupInfo.hStdOutput = GetStdHandle(-11);
    startup.StartupInfo.hStdError = GetStdHandle(-12);
    startup.lpAttributeList = list;

    PROCESS_INFORMATION info;
    if (!CreateProcess(exe, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, std.Count > 0, ExtendedStartupInfo | Suspended | NoWindow, IntPtr.Zero, directory, ref startup, out info)) throw new Win32Exception();
    if (!AssignProcessToJobObject(job, info.hProcess)) { TerminateProcess(info.hProcess, 1); throw new Win32Exception(); }
    ResumeThread(info.hThread);
    WaitForSingleObject(info.hProcess, 0xFFFFFFFF);
    uint code;
    GetExitCodeProcess(info.hProcess, out code);
    DeleteProcThreadAttributeList(list);
    return (int)code;
  }
}
'@

# Lets the run's container read (or also write) one folder and everything in it.
function Grant([string]$Folder, [string]$Sid, [string]$Rights, [bool]$Required) {
  & icacls.exe $Folder /grant "*${Sid}:(OI)(CI)$Rights" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) {
    # Folders under Program Files are already readable by app containers, and only an administrator can change them.
    if ($Required) { throw "Couldn't open $Folder to the 3D sandbox." }
    [Console]::Error.WriteLine("Note: couldn't grant the 3D sandbox reading of $Folder; it may already be readable.")
  }
}

$name = 'Kinomend.Scene3d.' + [guid]::NewGuid().ToString('N').Substring(0, 16)
$granted = @()
$code = 70
try {
  $sid = [KinomendSandbox]::Sid($name)
  if ($Check) {
    $cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $code = [KinomendSandbox]::Run($name, $cmd, '"' + $cmd + '" /d /c exit 0', $env:SystemRoot)
  } elseif (-not $Job) {
    throw 'Give -Job <sandbox.json> or -Check.'
  } else {
    $cfg = Get-Content -Raw -LiteralPath $Job | ConvertFrom-Json
    foreach ($f in $cfg.read) { Grant $f $sid 'RX' $false; $granted += $f }
    foreach ($f in $cfg.write) { Grant $f $sid 'M' $true; $granted += $f }
    $code = [KinomendSandbox]::Run($name, $cfg.exe, $cfg.commandLine, $cfg.cwd)
  }
} catch {
  [Console]::Error.WriteLine("The Windows sandbox for 3D scenes failed: $($_.Exception.Message)")
  $code = 70
} finally {
  # The grants and the container go with the run.
  foreach ($f in $granted) { & icacls.exe $f /remove:g "*$sid" /Q | Out-Null }
  [KinomendSandbox]::Delete($name)
}
exit $code
