# Windows PowerShell 5.1's provider and legacy .NET path normalization can reject
# deep installed payloads. Use Unicode Win32 APIs with extended-length paths;
# this does not require LongPathsEnabled, PowerShell 7, or global runtime switches.
if (-not ('KunInstallerPayloadCopy' -as [type])) {
  # NSIS's plugin directory contains a native System.dll. CodeDOM's default
  # short references can bind that file instead of the framework assembly.
  # CompilerParameters replaces those defaults; use already-loaded framework
  # locations, never the working directory or a caller-provided assembly path.
  $payloadCompiler = [System.CodeDom.Compiler.CompilerParameters]::new()
  $payloadCompiler.GenerateInMemory = $true
  $payloadCompiler.CompilerOptions = '/nostdlib'
  [void]$payloadCompiler.ReferencedAssemblies.Add([System.Object].Assembly.Location)
  [void]$payloadCompiler.ReferencedAssemblies.Add([System.ComponentModel.Win32Exception].Assembly.Location)
  Add-Type -CompilerParameters $payloadCompiler -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class KunInstallerPayloadCopy {
  const uint Invalid = 0xffffffff, Directory = 0x10, Reparse = 0x400, ReadOnly = 1;
  static readonly IntPtr InvalidHandle = new IntPtr(-1);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct FindData {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint SizeHigh, SizeLow, Reserved0, Reserved1;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Alternate;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct FileData {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint SizeHigh, SizeLow;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetFileAttributesExW(string path, int level, out FileData data);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern uint GetFileAttributesW(string path);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SetFileAttributesW(string path, uint attributes);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr FindFirstFileW(string path, out FindData data);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool FindNextFileW(IntPtr handle, out FindData data);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool FindClose(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateDirectoryW(string path, IntPtr security);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CopyFileW(string source, string destination, bool failIfExists);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool MoveFileExW(string existingPath, string newPath, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool DeleteFileW(string path);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool RemoveDirectoryW(string path);
  [StructLayout(LayoutKind.Sequential)]
  struct RmUniqueProcess {
    public int dwProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RmProcessInfo {
    public RmUniqueProcess Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint sessionHandle, int sessionFlags, System.Text.StringBuilder sessionKey);
  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint sessionHandle);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(
    uint sessionHandle,
    uint fileCount, string[] fileNames,
    uint applicationCount, [In] RmUniqueProcess[] applications,
    uint serviceCount, string[] serviceNames);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmGetList(
    uint sessionHandle,
    out uint procInfoNeeded,
    ref uint procInfo,
    [In, Out] RmProcessInfo[] affectedApps,
    ref uint rebootReasons);

  static Exception Error(string operation, string path) {
    return new IOException(operation + ": " + path, new Win32Exception(Marshal.GetLastWin32Error()));
  }
  public static string Extended(string path) {
    if (path.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase)) return path;
    return path.StartsWith(@"\\") ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
  }
  static uint Attributes(string path, bool optional) {
    uint attributes = GetFileAttributesW(path);
    if (attributes == Invalid) {
      int error = Marshal.GetLastWin32Error();
      if (optional && (error == 2 || error == 3)) return Invalid;
      throw Error("Cannot inspect payload", path);
    }
    if ((attributes & Reparse) != 0) throw new IOException("Payload contains a reparse point: " + path);
    return attributes;
  }
  static List<string> Children(string path) {
    var names = new List<string>();
    FindData data;
    IntPtr handle = FindFirstFileW(path + @"\*", out data);
    if (handle == InvalidHandle) {
      if (Marshal.GetLastWin32Error() == 2) return names;
      throw Error("Cannot enumerate payload", path);
    }
    try {
      do {
        if (data.Name != "." && data.Name != "..") names.Add(data.Name);
      } while (FindNextFileW(handle, out data));
      if (Marshal.GetLastWin32Error() != 18) throw Error("Cannot enumerate payload", path);
    } finally { FindClose(handle); }
    return names;
  }
  static void ValidateTree(string path, bool optional) {
    uint attributes = Attributes(path, optional);
    if (attributes == Invalid || (attributes & Directory) == 0) return;
    foreach (string name in Children(path)) ValidateTree(path + @"\" + name, false);
  }
  // Check every existing ancestor, including dangling links, before any write.
  static void ValidateAncestors(string path) {
    string current = path;
    while (!String.IsNullOrEmpty(current)) {
      Attributes(Extended(current), true);
      current = Path.GetDirectoryName(current);
    }
  }
  // Preserve the required trailing backslash on extended drive roots (\\?\D:\)
  // and stop before stripping past a UNC share root (\\?\UNC\server\share).
  static int ExtendedRootLength(string path) {
    if (String.IsNullOrEmpty(path) || !path.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase)) {
      throw new IOException("Expected an extended-length payload path: " + path);
    }
    if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) {
      int serverEnd = path.IndexOf('\\', 8);
      if (serverEnd <= 8 || serverEnd == path.Length - 1) throw new IOException("Invalid UNC payload root: " + path);
      int shareEnd = path.IndexOf('\\', serverEnd + 1);
      int rootLength = shareEnd < 0 ? path.Length : shareEnd;
      if (rootLength == serverEnd + 1) throw new IOException("Invalid UNC payload root: " + path);
      return rootLength;
    }
    if (path.Length >= 7 &&
        ((path[4] >= 'A' && path[4] <= 'Z') || (path[4] >= 'a' && path[4] <= 'z')) &&
        path[5] == ':' && path[6] == '\\') {
      return 7;
    }
    throw new IOException("Invalid extended-length payload root: " + path);
  }
  static void EnsureDirectory(string path) {
    int rootLength = ExtendedRootLength(path);
    while (path.Length > rootLength && path.EndsWith(@"\", StringComparison.Ordinal)) {
      path = path.Substring(0, path.Length - 1);
    }
    uint attributes = Attributes(path, true);
    if (attributes != Invalid) {
      if ((attributes & Directory) == 0) throw new IOException("Payload destination is not a directory: " + path);
      return;
    }
    if (path.Length <= rootLength) {
      throw new IOException("Payload volume root is unavailable: " + path);
    }
    int separator = path.LastIndexOf('\\');
    string parent = separator < rootLength ? path.Substring(0, rootLength) : path.Substring(0, separator);
    EnsureDirectory(parent);
    if (!CreateDirectoryW(path, IntPtr.Zero)) throw Error("Cannot create payload directory", path);
  }
  static int retryWaitMs;
  static void RetrySharingViolation(Func<bool> operation, string label, string path) {
    int delay = 100;
    while (!operation()) {
      int error = Marshal.GetLastWin32Error();
      if ((error != 32 && error != 33) || retryWaitMs >= 10000) {
        throw new IOException(label + ": " + path, new Win32Exception(error));
      }
      int wait = Math.Min(delay, 10000 - retryWaitMs);
      Console.Error.WriteLine("FILE_BUSY win32Error=" + error + " retryMs=" + wait + " waitedMs=" + retryWaitMs);
      System.Threading.Thread.Sleep(wait);
      retryWaitMs += wait;
      delay = Math.Min(1000, delay * 2);
    }
  }
  static void CopyTree(string source, string destination) {
    uint attributes = Attributes(source, false);
    uint existing = Attributes(destination, true);
    if ((attributes & Directory) != 0) {
      EnsureDirectory(destination);
      foreach (string name in Children(source)) CopyTree(source + @"\" + name, destination + @"\" + name);
    } else {
      if (existing != Invalid && (existing & Directory) != 0) throw new IOException("Payload file conflicts with directory: " + destination);
      if (existing != Invalid && (existing & ReadOnly) != 0 && !SetFileAttributesW(destination, existing & ~ReadOnly)) {
        throw Error("Cannot replace read-only payload file", destination);
      }
      RetrySharingViolation(delegate {
        Attributes(source, false);
        Attributes(destination, true);
        return CopyFileW(source, destination, false);
      }, "Cannot copy payload", destination);
    }
  }
  static void DeleteTree(string path) {
    uint attributes = Attributes(path, false);
    if ((attributes & Directory) != 0) {
      foreach (string name in Children(path)) DeleteTree(path + @"\" + name);
    }
    if ((attributes & ReadOnly) != 0 && !SetFileAttributesW(path, attributes & ~ReadOnly)) throw Error("Cannot clear read-only payload", path);
    RetrySharingViolation(delegate {
      Attributes(path, false);
      return (attributes & Directory) != 0 ? RemoveDirectoryW(path) : DeleteFileW(path);
    }, "Cannot remove stale payload backup", path);
  }
  public static void Validate(string path) {
    ValidateAncestors(path);
    ValidateTree(Extended(path), false);
  }
  static string OrdinaryLiteralPath(string path) {
    if (path != null && path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + path.Substring(8);
    if (path != null && path.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase)) return path.Substring(4);
    return path;
  }
  static void ValidateLiteralInspectionAncestors(string path) {
    path = OrdinaryLiteralPath(path);
    // Do not invoke legacy System.IO normalization on the very long path being
    // diagnosed. Accept only ordinary absolute drive/UNC paths with literal,
    // normalized segments; device namespaces and traversal are not diagnostic
    // escape hatches. Mutation APIs retain their existing validation unchanged.
    if (String.IsNullOrEmpty(path) || path.IndexOf('/') >= 0) throw new IOException("Invalid literal inspection path.");
    int rootLength;
    if (path.Length >= 3 && ((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z')) &&
        path[1] == ':' && path[2] == '\\') {
      rootLength = 3;
    } else if (path.StartsWith(@"\\") && !path.StartsWith(@"\\?\") && !path.StartsWith(@"\\.\")) {
      int serverEnd = path.IndexOf('\\', 2);
      if (serverEnd <= 2 || serverEnd == path.Length - 1) throw new IOException("Invalid UNC inspection root.");
      int shareEnd = path.IndexOf('\\', serverEnd + 1);
      rootLength = shareEnd < 0 ? path.Length : shareEnd;
      if (rootLength == serverEnd + 1) throw new IOException("Invalid UNC inspection root.");
    } else {
      throw new IOException("Inspection requires an absolute drive or UNC path.");
    }
    string segments = path.StartsWith(@"\\") ? path.Substring(2) : path.Substring(3);
    foreach (string segment in segments.TrimEnd('\\').Split('\\')) {
      if (segment == "." || segment == ".." || segment.IndexOfAny(new char[] { ':', '*', '?', '"', '<', '>', '|', '\0' }) >= 0 ||
          (segment.Length == 0 && segments.Length != 0)) throw new IOException("Inspection requires normalized literal segments.");
    }
    string current = path;
    while (current.Length > rootLength && current.EndsWith(@"\")) current = current.Substring(0, current.Length - 1);
    while (true) {
      Attributes(Extended(current), true);
      if (current.Length <= rootLength) break;
      int separator = current.LastIndexOf('\\');
      current = separator < rootLength ? path.Substring(0, rootLength) : current.Substring(0, separator);
    }
  }
  public sealed class LiteralFileInfo {
    public bool Exists { get; internal set; }
    public bool IsDirectory { get; internal set; }
    public ulong Length { get; internal set; }
  }
  public static LiteralFileInfo GetLiteralFileInfo(string path) {
    ValidateLiteralInspectionAncestors(path);
    FileData data;
    if (!GetFileAttributesExW(Extended(path), 0, out data)) {
      int error = Marshal.GetLastWin32Error();
      if (error == 2 || error == 3) return new LiteralFileInfo();
      throw new IOException("Cannot inspect payload: " + path, new Win32Exception(error));
    }
    if ((data.Attributes & Reparse) != 0) throw new IOException("Payload contains a reparse point: " + path);
    return new LiteralFileInfo {
      Exists = true, IsDirectory = (data.Attributes & Directory) != 0,
      Length = ((ulong)data.SizeHigh << 32) | data.SizeLow
    };
  }
  [StructLayout(LayoutKind.Sequential)]
  struct HandleFileData {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(
    string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle, out HandleFileData data);
  public static string ReadLiteralUtf8File(string path) {
    ValidateLiteralInspectionAncestors(path);
    // Native open + handle-based FileStream bypass .NET Framework's MAX_PATH
    // normalization. Do not follow a leaf reparse point even if it races open.
    using (var handle = CreateFileW(Extended(path), 0x80000000, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero)) {
      if (handle.IsInvalid) throw Error("Cannot read payload", path);
      HandleFileData data;
      if (!GetFileInformationByHandle(handle, out data)) throw Error("Cannot inspect opened payload", path);
      if ((data.Attributes & (Reparse | Directory)) != 0) throw new IOException("Payload is not a regular file: " + path);
      using (var stream = new FileStream(handle, FileAccess.Read))
      using (var reader = new StreamReader(stream, System.Text.Encoding.UTF8, true)) return reader.ReadToEnd();
    }
  }
  // Diagnostic only: never parse this string to authorize a payload.
  public static string InspectLiteralFile(string path) {
    ValidateLiteralInspectionAncestors(path);
    FileData data;
    if (!GetFileAttributesExW(Extended(path), 0, out data)) {
      return "exists=false win32Error=" + Marshal.GetLastWin32Error();
    }
    if ((data.Attributes & Reparse) != 0) throw new IOException("Payload contains a reparse point: " + path);
    ulong size = ((ulong)data.SizeHigh << 32) | data.SizeLow;
    return "exists=true kind=" + ((data.Attributes & Directory) == 0 ? "file" : "directory") +
      " bytes=" + size.ToString(System.Globalization.CultureInfo.InvariantCulture);
  }
  public static void Remove(string path) {
    retryWaitMs = 0;
    ValidateAncestors(path);
    string target = Extended(path);
    ValidateTree(target, true);
    if (Attributes(target, true) != Invalid) DeleteTree(target);
  }
  public static void Copy(string source, string destination, bool replaceDestination) {
    retryWaitMs = 0;
    // Roots are normalized by the caller; never delete or copy overlapping trees.
    if (String.Equals(source, destination, StringComparison.OrdinalIgnoreCase) ||
        source.StartsWith(destination + @"\", StringComparison.OrdinalIgnoreCase) ||
        destination.StartsWith(source + @"\", StringComparison.OrdinalIgnoreCase)) {
      throw new IOException("Payload source and destination must not overlap.");
    }
    ValidateAncestors(source);
    ValidateAncestors(destination);
    string from = Extended(source), to = Extended(destination);
    ValidateTree(from, false);
    ValidateTree(to, true);
    if (replaceDestination && Attributes(to, true) != Invalid) DeleteTree(to);
    CopyTree(from, to);
  }
  static void CompareTree(string source, string destination) {
    uint left = Attributes(source, false), right = Attributes(destination, false);
    if ((left & Directory) != (right & Directory)) throw new IOException("Staged payload entry type differs: " + destination);
    if ((left & Directory) != 0) {
      var sourceNames = Children(source);
      var destinationNames = new Dictionary<string, bool>(StringComparer.Ordinal);
      foreach (string name in Children(destination)) destinationNames.Add(name, true);
      if (sourceNames.Count != destinationNames.Count) throw new IOException("Staged payload tree differs: " + destination);
      foreach (string name in sourceNames) {
        if (!destinationNames.ContainsKey(name)) throw new IOException("Staged payload entry is missing: " + name);
        CompareTree(source + @"\" + name, destination + @"\" + name);
      }
      return;
    }
    FileData sourceData, destinationData;
    if (!GetFileAttributesExW(source, 0, out sourceData)) throw Error("Cannot inspect candidate file", source);
    if (!GetFileAttributesExW(destination, 0, out destinationData)) throw Error("Cannot inspect staged file", destination);
    if (sourceData.SizeHigh != destinationData.SizeHigh || sourceData.SizeLow != destinationData.SizeLow) {
      throw new IOException("Staged payload file size differs: " + destination);
    }
  }
  public static void CopyExtractedCandidate(string source, string destination) {
    ValidateAncestors(source);
    ValidateAncestors(destination);
    string from = Extended(source), to = Extended(destination);
    if ((Attributes(from, false) & Directory) == 0) throw new IOException("Extracted candidate is not a directory.");
    uint existing = Attributes(to, true);
    if (existing != Invalid && ((existing & Directory) == 0 || Children(to).Count != 0)) {
      throw new IOException("The automatic update stage is not empty; refusing to merge candidate files.");
    }
    Copy(source, destination, false);
    CompareExtractedCandidate(source, destination);
  }
  public static void CompareExtractedCandidate(string source, string destination) {
    ValidateAncestors(source);
    ValidateAncestors(destination);
    CompareTree(Extended(source), Extended(destination));
  }
  public static void EnsureDirectoryExists(string path) {
    ValidateAncestors(path);
    EnsureDirectory(Extended(path));
  }
  public static void ValidateTreeIfPresent(string path) {
    ValidateAncestors(path);
    ValidateTree(Extended(path), true);
  }
  public static void CreateNewDirectory(string path) {
    ValidateAncestors(path);
    // A manual staging directory must be created here, never adopted or created recursively.
    if (!CreateDirectoryW(Extended(path), IntPtr.Zero)) throw Error("Cannot create manual staging directory", path);
  }
  public static void MoveEntry(string source, string destination, int maxWaitMs) {
    if (maxWaitMs < 0) maxWaitMs = 0;
    if (String.Equals(source, destination, StringComparison.OrdinalIgnoreCase) ||
        source.StartsWith(destination + @"\", StringComparison.OrdinalIgnoreCase) ||
        destination.StartsWith(source + @"\", StringComparison.OrdinalIgnoreCase)) {
      throw new IOException("Payload move source and destination must not overlap.");
    }
    ValidateAncestors(source);
    ValidateAncestors(destination);
    string from = Extended(source), to = Extended(destination);
    uint attributes = Attributes(from, false);
    bool isDirectory = (attributes & Directory) != 0;
    if (Attributes(to, true) != Invalid) {
      throw new IOException("Payload move destination already exists: " + destination);
    }
    int waited = 0, delay = 100;
    // flags=0 forbids MOVEFILE_COPY_ALLOWED so renames stay atomic and same-volume.
    while (!MoveFileExW(from, to, 0)) {
      int error = Marshal.GetLastWin32Error();
      // Directory renames fail with ERROR_ACCESS_DENIED (5) when a descendant handle
      // or working directory is still held; cap that retry window below sharing waits.
      int budget = (isDirectory && error == 5) ? Math.Min(maxWaitMs, 3000) : maxWaitMs;
      bool retryable = error == 32 || error == 33 || (isDirectory && error == 5);
      if (!retryable || waited >= budget) {
        throw new IOException("Cannot move payload entry (win32Error=" + error + "): " + source, new Win32Exception(error));
      }
      int wait = Math.Min(delay, budget - waited);
      Console.Error.WriteLine("FILE_BUSY win32Error=" + error + " retryMs=" + wait + " waitedMs=" + waited);
      System.Threading.Thread.Sleep(wait);
      waited += wait;
      delay = Math.Min(1000, delay * 2);
      Attributes(from, false);
      if (Attributes(to, true) != Invalid) {
        throw new IOException("Payload move destination already exists: " + destination);
      }
    }
  }
  public static void RemoveEmptyDirectory(string path, int maxWaitMs) {
    if (maxWaitMs < 0) maxWaitMs = 0;
    ValidateAncestors(path);
    string target = Extended(path);
    uint attributes = Attributes(target, true);
    if (attributes == Invalid) return;
    if ((attributes & Directory) == 0) throw new IOException("Payload cleanup target is not a directory: " + path);
    if (Children(target).Count != 0) return;
    if ((attributes & ReadOnly) != 0 && !SetFileAttributesW(target, attributes & ~ReadOnly)) {
      throw Error("Cannot clear read-only directory", path);
    }
    int waited = 0, delay = 100;
    while (!RemoveDirectoryW(target)) {
      int error = Marshal.GetLastWin32Error();
      if ((error != 32 && error != 33) || waited >= maxWaitMs) {
        throw new IOException("Cannot remove empty directory (win32Error=" + error + "): " + path, new Win32Exception(error));
      }
      int wait = Math.Min(delay, maxWaitMs - waited);
      Console.Error.WriteLine("FILE_BUSY win32Error=" + error + " retryMs=" + wait + " waitedMs=" + waited);
      System.Threading.Thread.Sleep(wait);
      waited += wait;
      delay = Math.Min(1000, delay * 2);
      attributes = Attributes(target, true);
      if (attributes == Invalid || Children(target).Count != 0) return;
    }
  }
  static void CollectOrdinaryFiles(string extendedPath, List<string> priority, List<string> others, int limit, ref int visited) {
    if (priority.Count >= limit || visited >= 2048) return;
    visited += 1;
    uint attributes;
    try { attributes = Attributes(extendedPath, true); } catch { return; }
    if (attributes == Invalid) return;
    if ((attributes & Directory) == 0) {
      string ordinary = OrdinaryLiteralPath(extendedPath);
      if (ordinary.Length < 260) {
        string lower = ordinary.ToLowerInvariant();
        if (lower.EndsWith(".exe") || lower.EndsWith(".dll") || lower.EndsWith(".node") ||
            lower.EndsWith(".asar") || lower.EndsWith(".pak")) {
          priority.Add(ordinary);
        } else if (others.Count < limit) {
          others.Add(ordinary);
        }
      }
      return;
    }
    List<string> names;
    try { names = Children(extendedPath); } catch { return; }
    foreach (string name in names) {
      if (priority.Count >= limit || visited >= 2048) return;
      CollectOrdinaryFiles(extendedPath + @"\" + name, priority, others, limit, ref visited);
    }
  }
  // Best-effort Restart Manager lookup for diagnostics only; never alters control flow.
  public static string[] FindLockingProcesses(string path) {
    try {
      const int limit = 128;
      var priority = new List<string>();
      var others = new List<string>();
      int visited = 0;
      CollectOrdinaryFiles(Extended(path), priority, others, limit, ref visited);
      var files = new List<string>(priority);
      for (int i = 0; i < others.Count && files.Count < limit; i++) files.Add(others[i]);
      if (files.Count == 0) return new string[0];
      uint session;
      var key = new System.Text.StringBuilder(64);
      if (RmStartSession(out session, 0, key) != 0) return new string[0];
      try {
        if (RmRegisterResources(session, (uint)files.Count, files.ToArray(), 0, null, 0, null) != 0) {
          return new string[0];
        }
        uint needed = 0, count = 0, reasons = 0;
        int status = RmGetList(session, out needed, ref count, null, ref reasons);
        for (int attempt = 0; attempt < 2 && status == 234 && needed > 0; attempt++) {
          var apps = new RmProcessInfo[needed];
          count = needed;
          status = RmGetList(session, out needed, ref count, apps, ref reasons);
          if (status == 0) {
            var seen = new Dictionary<int, bool>();
            var result = new List<string>();
            int total = (int)Math.Min(count, (uint)apps.Length);
            for (int i = 0; i < total; i++) {
              int pid = apps[i].Process.dwProcessId;
              if (seen.ContainsKey(pid)) continue;
              seen.Add(pid, true);
              string name = (apps[i].strAppName ?? "").Replace('\r', ' ').Replace('\n', ' ').Trim();
              result.Add("pid=" + pid + (name.Length > 0 ? " name=" + name : ""));
            }
            return result.ToArray();
          }
        }
        return new string[0];
      } finally {
        RmEndSession(session);
      }
    } catch {
      return new string[0];
    }
  }
}
'@
}

function Copy-RecoveryPayloadTree([string]$Source, [string]$Destination, [bool]$ReplaceDestination = $false) {
  Assert-SafeInstallRoot $Source 'Automatic update payload source'
  Assert-SafeInstallRoot $Destination 'Automatic update payload destination'
  [KunInstallerPayloadCopy]::Copy((Normalize-FullPath $Source), (Normalize-FullPath $Destination), $ReplaceDestination)
}

function Remove-RecoveryPayloadTree([string]$PathValue) {
  Assert-SafeInstallRoot $PathValue 'Automatic update payload cleanup'
  [KunInstallerPayloadCopy]::Remove((Normalize-FullPath $PathValue))
}
