using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;

// OLE 调用现有资源管理器窗口的导航接口，不合成键盘输入，也不启动新的窗口。
public static class ExplorerNavigation {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHParseDisplayName(string name, IntPtr bind, out IntPtr item, uint attributes, out uint actualAttributes);

  [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ShellServices {
    [PreserveSig] int QueryService(ref Guid service, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object result);
  }

  [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ShellBrowser {
    // IOleWindow 及 IShellBrowser 中 BrowseObject 之前的 vtable 槽位。仅调用 BrowseObject。
    [PreserveSig] int GetWindow(out IntPtr hwnd);
    [PreserveSig] int ContextSensitiveHelp(int enter);
    [PreserveSig] int InsertMenusSB(IntPtr menu, IntPtr widths);
    [PreserveSig] int SetMenuSB(IntPtr menu, IntPtr menuOle, IntPtr active);
    [PreserveSig] int RemoveMenusSB(IntPtr menu);
    [PreserveSig] int SetStatusTextSB(IntPtr text);
    [PreserveSig] int EnableModelessSB(int enable);
    [PreserveSig] int TranslateAcceleratorSB(IntPtr message, ushort id);
    [PreserveSig] int BrowseObject(IntPtr item, uint flags);
  }

  static bool TryBrowseInPlace(object browser, string folder, Action verifyForeground) {
    var services = browser as ShellServices;
    if (services == null) return false;
    var service = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
    var iid = typeof(ShellBrowser).GUID;
    object nativeBrowser = null;
    IntPtr item = IntPtr.Zero;
    try {
      if (services.QueryService(ref service, ref iid, out nativeBrowser) < 0) return false;
      var target = nativeBrowser as ShellBrowser;
      uint attributes;
      if (target == null || SHParseDisplayName(folder, IntPtr.Zero, out item, 0, out attributes) < 0) return false;
      verifyForeground();
      // SBSP_SAMEBROWSER | SBSP_ABSOLUTE
      if (target.BrowseObject(item, 0x0001) < 0) {
        throw new HelperError("outcome_unknown", "资源管理器未确认当前窗口导航，请先核对当前位置");
      }
      return true;
    } finally {
      if (item != IntPtr.Zero) Marshal.FreeCoTaskMem(item);
      Release(nativeBrowser);
    }
  }

  static object Dispatch(object target, string member, BindingFlags operation, params object[] args) {
    return target.GetType().InvokeMember(member, operation | BindingFlags.OptionalParamBinding, null, target, args);
  }

  static void Release(object value) {
    if (value != null && Marshal.IsComObject(value)) Marshal.ReleaseComObject(value);
  }

  public static Dictionary<string, object> Navigate(long hwnd, string folderPath, Action verifyForeground) {
    if (hwnd <= 0) throw new HelperError("invalid_args", "资源管理器导航需要 expectedWindow");
    if (string.IsNullOrEmpty(folderPath) || folderPath.Length < 3 || folderPath[1] != ':' ||
        (folderPath[2] != '\\' && folderPath[2] != '/')) {
      throw new HelperError("invalid_args", "资源管理器导航需要绝对本地文件夹路径");
    }
    string folder;
    try {
      folder = Path.GetFullPath(folderPath);
      if (new DriveInfo(Path.GetPathRoot(folder)).DriveType == DriveType.Network || !Directory.Exists(folder)) {
        throw new HelperError("invalid_args", "目标不是可访问的本地文件夹");
      }
    } catch (ArgumentException) {
      throw new HelperError("invalid_args", "本地文件夹路径无效");
    } catch (NotSupportedException) {
      throw new HelperError("invalid_args", "不支持该文件夹路径");
    }
    verifyForeground();
    object shell = null, windows = null;
    try {
      shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application", true));
      windows = Dispatch(shell, "Windows", BindingFlags.InvokeMethod);
      int count = Convert.ToInt32(Dispatch(windows, "Count", BindingFlags.GetProperty));
      string explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
      for (int i = 0; i < count; i++) {
        object browser = null;
        try {
          try { browser = Dispatch(windows, "Item", BindingFlags.InvokeMethod, i); }
          catch (TargetInvocationException) { continue; }
          if (browser == null) continue;
          long handle;
          try { handle = Convert.ToInt64(Dispatch(browser, "HWND", BindingFlags.GetProperty)); }
          catch (TargetInvocationException) { continue; }
          if (handle != hwnd) continue;
          string exe = Convert.ToString(Dispatch(browser, "FullName", BindingFlags.GetProperty));
          if (!string.Equals(explorer, exe, StringComparison.OrdinalIgnoreCase)) continue;
          bool direct = TryBrowseInPlace(browser, folder, verifyForeground);
          if (!direct) {
            verifyForeground();
            try {
              Dispatch(browser, "Navigate", BindingFlags.InvokeMethod, folder);
            } catch (TargetInvocationException) {
              throw new HelperError("outcome_unknown", "资源管理器没有确认收到导航请求，请先核对当前位置");
            }
          }
          return new Dictionary<string, object> {
            { "navigationRequested", true }, { "hwnd", hwnd }, { "folderPath", folder },
            { "method", direct ? "shell-browse-object" : "shell-navigate" }
          };
        } finally { Release(browser); }
      }
    } finally {
      Release(windows);
      Release(shell);
    }
    throw new HelperError("window_not_found", "未找到该句柄对应的资源管理器窗口");
  }
}
