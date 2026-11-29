<#
.SYNOPSIS
    USB Scope: lists every USB device on this computer, with its port, its
    USB 2 / USB 3 speed and its USB-C connector.

.DESCRIPTION
    Reads the USB host controllers, hubs and ports directly from Windows.
    No install and no admin rights. Writes a JSON report and an HTML report
    to Documents\USB Scope, then opens the HTML report.

    https://www.lucidsoup.com/usb/

.PARAMETER Json
    Prints the report as JSON and does nothing else.

.PARAMETER NoBrowser
    Does not open the HTML report.

.PARAMETER All
    Also lists the empty ports in the console.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\usb-scope.ps1
#>
[CmdletBinding()]
param(
    [switch]$Json,
    [switch]$NoBrowser,
    [switch]$All,
    [string]$OutDir
)

$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
    Write-Error 'USB Scope runs on Windows only.'
    exit 1
}

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// USB Scope scanner. C# 5 only: Windows PowerShell 5.1 compiles this with the
// .NET Framework compiler. No string interpolation, no ?. and no out var.
namespace LucidSoup.UsbScope
{
    public class UsbConnector
    {
        public bool UserConnectable { get; set; }
        public bool TypeC { get; set; }
        public bool DebugCapable { get; set; }
        public bool MultipleCompanions { get; set; }
        public int CompanionIndex { get; set; }
        public int CompanionPort { get; set; }
        public string CompanionHub { get; set; }
    }

    public class UsbInterface
    {
        public int Number { get; set; }
        public int Class { get; set; }
        public int SubClass { get; set; }
        public int Protocol { get; set; }
        public int Endpoints { get; set; }
        public string Name { get; set; }
    }

    public class UsbDevice
    {
        public string VendorId { get; set; }
        public string ProductId { get; set; }
        public string UsbVersion { get; set; }
        public string DeviceVersion { get; set; }
        public int Class { get; set; }
        public int SubClass { get; set; }
        public int Protocol { get; set; }
        public string Manufacturer { get; set; }
        public string Product { get; set; }
        public string Serial { get; set; }
        public string FriendlyName { get; set; }
        public string InstanceId { get; set; }
        public int Speed { get; set; }
        public string SpeedText { get; set; }
        public int SpeedMbps { get; set; }
        public bool SuperSpeed { get; set; }
        public bool SuperSpeedPlus { get; set; }
        public bool SuperSpeedCapable { get; set; }
        public bool SuperSpeedPlusCapable { get; set; }
        public bool IsHub { get; set; }
        public int MaxPowerMilliamps { get; set; }
        public bool SelfPowered { get; set; }
        public int Address { get; set; }
        public List<UsbInterface> Interfaces { get; set; }
        public List<string> Warnings { get; set; }
        public UsbHub Hub { get; set; }

        public UsbDevice()
        {
            Interfaces = new List<UsbInterface>();
            Warnings = new List<string>();
        }
    }

    public class UsbPort
    {
        public int Index { get; set; }
        public string Status { get; set; }
        public bool Usb11 { get; set; }
        public bool Usb20 { get; set; }
        public bool Usb30 { get; set; }
        public UsbConnector Connector { get; set; }
        public UsbDevice Device { get; set; }
    }

    public class UsbHub
    {
        public string Name { get; set; }
        public string Path { get; set; }
        public string Type { get; set; }
        public int PortCount { get; set; }
        public bool BusPowered { get; set; }
        public List<UsbPort> Ports { get; set; }

        public UsbHub() { Ports = new List<UsbPort>(); }
    }

    public class UsbController
    {
        public string Name { get; set; }
        public string Kind { get; set; }
        public string InstanceId { get; set; }
        public UsbHub RootHub { get; set; }
        public string Error { get; set; }
    }

    public class UsbReport
    {
        public string Tool { get; set; }
        public string Version { get; set; }
        public string Computer { get; set; }
        public string Windows { get; set; }
        public string Generated { get; set; }
        public List<UsbController> Controllers { get; set; }
        public List<string> Errors { get; set; }

        public UsbReport()
        {
            Controllers = new List<UsbController>();
            Errors = new List<string>();
        }
    }

    public static class Scanner
    {
        public const string ToolVersion = "1.0";

        // ---- Win32 ----

        [StructLayout(LayoutKind.Sequential)]
        struct SP_DEVICE_INTERFACE_DATA
        {
            public int cbSize;
            public Guid InterfaceClassGuid;
            public int Flags;
            public IntPtr Reserved;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct SP_DEVINFO_DATA
        {
            public int cbSize;
            public Guid ClassGuid;
            public int DevInst;
            public IntPtr Reserved;
        }

        const int DIGCF_PRESENT = 0x2;
        const int DIGCF_ALLCLASSES = 0x4;
        const int DIGCF_DEVICEINTERFACE = 0x10;
        const int SPDRP_DEVICEDESC = 0x0;
        const int SPDRP_DRIVER = 0x9;
        const int SPDRP_FRIENDLYNAME = 0xC;
        const uint GENERIC_WRITE = 0x40000000;
        const uint FILE_SHARE_WRITE = 0x2;
        const uint OPEN_EXISTING = 3;

        const uint IOCTL_USB_GET_ROOT_HUB_NAME = 0x220408;
        const uint IOCTL_USB_GET_NODE_INFORMATION = 0x220408;
        const uint IOCTL_USB_GET_DESCRIPTOR_FROM_NODE_CONNECTION = 0x220410;
        const uint IOCTL_USB_GET_NODE_CONNECTION_NAME = 0x220414;
        const uint IOCTL_USB_GET_NODE_CONNECTION_DRIVERKEY_NAME = 0x220420;
        const uint IOCTL_USB_GET_NODE_CONNECTION_INFORMATION_EX = 0x220448;
        const uint IOCTL_USB_GET_HUB_INFORMATION_EX = 0x220454;
        const uint IOCTL_USB_GET_PORT_CONNECTOR_PROPERTIES = 0x220458;
        const uint IOCTL_USB_GET_NODE_CONNECTION_INFORMATION_EX_V2 = 0x22045C;

        static readonly Guid GUID_USB_HOST_CONTROLLER = new Guid("3ABF6F2D-71C4-462A-8A92-1E6861E6AF27");
        static readonly IntPtr INVALID = new IntPtr(-1);

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr SetupDiGetClassDevs(ref Guid classGuid, IntPtr enumerator, IntPtr hwnd, int flags);

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "SetupDiGetClassDevsW")]
        static extern IntPtr SetupDiGetAllClassDevs(IntPtr classGuid, IntPtr enumerator, IntPtr hwnd, int flags);

        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid guid, int index, ref SP_DEVICE_INTERFACE_DATA data);

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA data, IntPtr detail, int size, out int required, ref SP_DEVINFO_DATA info);

        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiEnumDeviceInfo(IntPtr set, int index, ref SP_DEVINFO_DATA info);

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetupDiGetDeviceRegistryProperty(IntPtr set, ref SP_DEVINFO_DATA info, int prop, out int regType, byte[] buffer, int size, out int required);

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetupDiGetDeviceInstanceId(IntPtr set, ref SP_DEVINFO_DATA info, StringBuilder id, int size, out int required);

        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle h, uint code, [In, Out] byte[] inBuf, int inSize, [In, Out] byte[] outBuf, int outSize, out int returned, IntPtr overlapped);

        // ---- scan ----

        class PnpInfo
        {
            public string Name;
            public string InstanceId;
        }

        public static UsbReport Scan()
        {
            UsbReport report = new UsbReport();
            report.Tool = "USB Scope";
            report.Version = ToolVersion;
            report.Computer = Environment.MachineName;
            report.Windows = Environment.OSVersion.VersionString;
            report.Generated = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:sszzz");

            Dictionary<string, PnpInfo> byDriverKey = new Dictionary<string, PnpInfo>(StringComparer.OrdinalIgnoreCase);
            try { byDriverKey = MapDriverKeys(); }
            catch (Exception e) { report.Errors.Add("Device names: " + e.Message); }

            Guid g = GUID_USB_HOST_CONTROLLER;
            IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
            if (set == INVALID)
            {
                report.Errors.Add("Windows did not list the USB host controllers (error " + Marshal.GetLastWin32Error() + ").");
                return report;
            }
            try
            {
                for (int i = 0; ; i++)
                {
                    SP_DEVICE_INTERFACE_DATA ifd = new SP_DEVICE_INTERFACE_DATA();
                    ifd.cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA));
                    if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref ifd)) break;

                    SP_DEVINFO_DATA info = new SP_DEVINFO_DATA();
                    info.cbSize = Marshal.SizeOf(typeof(SP_DEVINFO_DATA));
                    string path = InterfacePath(set, ref ifd, ref info);

                    UsbController c = new UsbController();
                    c.Name = RegistryString(set, ref info, SPDRP_FRIENDLYNAME);
                    if (string.IsNullOrEmpty(c.Name)) c.Name = RegistryString(set, ref info, SPDRP_DEVICEDESC);
                    if (string.IsNullOrEmpty(c.Name)) c.Name = "USB host controller";
                    c.InstanceId = InstanceId(set, ref info);
                    c.Kind = ControllerKind(c.Name);
                    report.Controllers.Add(c);

                    if (path == null) { c.Error = "No device path."; continue; }
                    try
                    {
                        string root = RootHubName(path);
                        if (root == null) { c.Error = "No root hub."; continue; }
                        c.RootHub = ReadHub(@"\\.\" + root, "Root hub", byDriverKey, 0, report.Errors);
                    }
                    catch (Exception e)
                    {
                        c.Error = e.Message;
                    }
                }
            }
            finally
            {
                SetupDiDestroyDeviceInfoList(set);
            }
            return report;
        }

        static string ControllerKind(string name)
        {
            string n = name.ToLowerInvariant();
            if (n.Contains("usb4")) return "USB4";
            if (n.Contains("extensible") || n.Contains("xhci") || n.Contains("3.")) return "xHCI (USB 3)";
            if (n.Contains("enhanced") || n.Contains("ehci")) return "EHCI (USB 2)";
            if (n.Contains("universal") || n.Contains("uhci")) return "UHCI (USB 1.1)";
            if (n.Contains("open") || n.Contains("ohci")) return "OHCI (USB 1.1)";
            return "USB";
        }

        static UsbHub ReadHub(string path, string name, Dictionary<string, PnpInfo> map, int depth, List<string> errors)
        {
            UsbHub hub = new UsbHub();
            hub.Path = path;
            hub.Name = name;
            if (depth > 8) return hub;

            using (SafeFileHandle h = CreateFile(path, GENERIC_WRITE, FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero))
            {
                if (h.IsInvalid)
                {
                    errors.Add("Could not open hub " + path + " (error " + Marshal.GetLastWin32Error() + ").");
                    return hub;
                }

                int ret;
                byte[] node = new byte[256];
                if (DeviceIoControl(h, IOCTL_USB_GET_NODE_INFORMATION, node, node.Length, node, node.Length, out ret, IntPtr.Zero) && ret >= 7)
                {
                    hub.PortCount = node[6];
                    if (ret > 75) hub.BusPowered = node[75] != 0;
                }

                byte[] ex = new byte[256];
                if (DeviceIoControl(h, IOCTL_USB_GET_HUB_INFORMATION_EX, ex, ex.Length, ex, ex.Length, out ret, IntPtr.Zero) && ret >= 6)
                {
                    int type = BitConverter.ToInt32(ex, 0);
                    int highest = BitConverter.ToUInt16(ex, 4);
                    if (highest > 0) hub.PortCount = highest;
                    hub.Type = type == 1 ? "Root hub" : (type == 2 ? "USB 2 hub" : (type == 3 ? "USB 3 hub" : "Hub"));
                }

                for (int port = 1; port <= hub.PortCount; port++)
                {
                    try { hub.Ports.Add(ReadPort(h, port, map, depth, errors)); }
                    catch (Exception e) { errors.Add(path + " port " + port + ": " + e.Message); }
                }
            }
            return hub;
        }

        static string[] Statuses = {
            "Empty", "Connected", "Failed to start (enumeration failed)", "General failure",
            "Over-current: the device draws too much power", "Not enough power", "Not enough bandwidth",
            "Hubs nested too deep", "In a legacy hub", "Starting", "Resetting"
        };

        static UsbPort ReadPort(SafeFileHandle h, int port, Dictionary<string, PnpInfo> map, int depth, List<string> errors)
        {
            UsbPort p = new UsbPort();
            p.Index = port;
            int ret;

            // Connector: USB-C, user-reachable, and the paired USB 2 / USB 3 port.
            byte[] cp = new byte[512];
            BitConverter.GetBytes(port).CopyTo(cp, 0);
            if (DeviceIoControl(h, IOCTL_USB_GET_PORT_CONNECTOR_PROPERTIES, cp, cp.Length, cp, cp.Length, out ret, IntPtr.Zero) && ret >= 16)
            {
                int props = BitConverter.ToInt32(cp, 8);
                UsbConnector c = new UsbConnector();
                c.UserConnectable = (props & 1) != 0;
                c.DebugCapable = (props & 2) != 0;
                c.MultipleCompanions = (props & 4) != 0;
                c.TypeC = (props & 8) != 0;
                c.CompanionIndex = BitConverter.ToUInt16(cp, 12);
                c.CompanionPort = BitConverter.ToUInt16(cp, 14);
                if (ret > 16) c.CompanionHub = WideString(cp, 16, ret - 16);
                p.Connector = c;
            }

            // Which USB generations the port speaks, and how the device is running.
            byte[] v2 = new byte[16];
            BitConverter.GetBytes(port).CopyTo(v2, 0);
            BitConverter.GetBytes(16).CopyTo(v2, 4);
            BitConverter.GetBytes(7).CopyTo(v2, 8);
            int v2flags = 0;
            bool haveV2 = false;
            if (DeviceIoControl(h, IOCTL_USB_GET_NODE_CONNECTION_INFORMATION_EX_V2, v2, v2.Length, v2, v2.Length, out ret, IntPtr.Zero) && ret >= 16)
            {
                int protocols = BitConverter.ToInt32(v2, 8);
                p.Usb11 = (protocols & 1) != 0;
                p.Usb20 = (protocols & 2) != 0;
                p.Usb30 = (protocols & 4) != 0;
                v2flags = BitConverter.ToInt32(v2, 12);
                haveV2 = true;
            }

            byte[] ci = new byte[512];
            BitConverter.GetBytes(port).CopyTo(ci, 0);
            if (!DeviceIoControl(h, IOCTL_USB_GET_NODE_CONNECTION_INFORMATION_EX, ci, ci.Length, ci, ci.Length, out ret, IntPtr.Zero) || ret < 35)
            {
                p.Status = "Unknown";
                return p;
            }
            int status = BitConverter.ToInt32(ci, 31);
            p.Status = status >= 0 && status < Statuses.Length ? Statuses[status] : "Status " + status;
            if (status == 0) return p;

            UsbDevice d = new UsbDevice();
            p.Device = d;
            int bcdUsb = BitConverter.ToUInt16(ci, 6);
            d.UsbVersion = Bcd(bcdUsb);
            d.Class = ci[8];
            d.SubClass = ci[9];
            d.Protocol = ci[10];
            d.VendorId = BitConverter.ToUInt16(ci, 12).ToString("X4");
            d.ProductId = BitConverter.ToUInt16(ci, 14).ToString("X4");
            d.DeviceVersion = Bcd(BitConverter.ToUInt16(ci, 16));
            int iManufacturer = ci[18], iProduct = ci[19], iSerial = ci[20];
            d.Speed = ci[23];
            d.IsHub = ci[24] != 0;
            d.Address = BitConverter.ToUInt16(ci, 25);

            if (haveV2)
            {
                d.SuperSpeed = (v2flags & 1) != 0;
                d.SuperSpeedCapable = (v2flags & 2) != 0;
                d.SuperSpeedPlus = (v2flags & 4) != 0;
                d.SuperSpeedPlusCapable = (v2flags & 8) != 0;
            }
            if (d.Speed >= 3) d.SuperSpeed = true;
            if (bcdUsb >= 0x0300) d.SuperSpeedCapable = true;
            SetSpeedText(d);

            if (status != 1) d.Warnings.Add(p.Status + ".");

            // Strings and configuration come from the device itself.
            if (status == 1)
            {
                int lang = 0x0409;
                byte[] langs = GetDescriptor(h, port, 3, 0, 0, 255);
                if (langs != null && langs.Length >= 4) lang = BitConverter.ToUInt16(langs, 2);
                d.Manufacturer = GetString(h, port, iManufacturer, lang);
                d.Product = GetString(h, port, iProduct, lang);
                d.Serial = GetString(h, port, iSerial, lang);
                ReadConfiguration(h, port, d);
            }

            string key = NodeString(h, IOCTL_USB_GET_NODE_CONNECTION_DRIVERKEY_NAME, port);
            PnpInfo pnp;
            if (key != null && map.TryGetValue(key, out pnp))
            {
                d.FriendlyName = pnp.Name;
                d.InstanceId = pnp.InstanceId;
            }

            // Diagnosis.
            if (status == 1 && bcdUsb >= 0x0300 && d.Speed < 3)
                d.Warnings.Add("This device supports USB 3 but runs at USB 2 speed. Use a USB 3 port and a USB 3 (SuperSpeed) cable.");
            else if (d.SuperSpeedPlusCapable && d.SuperSpeed && !d.SuperSpeedPlus)
                d.Warnings.Add("This device supports 10 Gbps or more but runs at 5 Gbps. The port or the cable limits it.");

            if (d.IsHub)
            {
                string child = NodeString(h, IOCTL_USB_GET_NODE_CONNECTION_NAME, port);
                if (child != null)
                {
                    string hubName = d.Product ?? d.FriendlyName ?? "Hub";
                    d.Hub = ReadHub(@"\\.\" + child, hubName, map, depth + 1, errors);
                }
            }
            return p;
        }

        static void SetSpeedText(UsbDevice d)
        {
            if (d.SuperSpeedPlus) { d.SpeedText = "SuperSpeed+ 10-20 Gbps (USB 3.2 Gen 2 / 2x2)"; d.SpeedMbps = 10000; }
            else if (d.Speed >= 3 || d.SuperSpeed) { d.SpeedText = "SuperSpeed 5 Gbps (USB 3.2 Gen 1)"; d.SpeedMbps = 5000; }
            else if (d.Speed == 2) { d.SpeedText = "High speed 480 Mbps (USB 2.0)"; d.SpeedMbps = 480; }
            else if (d.Speed == 1) { d.SpeedText = "Full speed 12 Mbps (USB 1.1)"; d.SpeedMbps = 12; }
            else { d.SpeedText = "Low speed 1.5 Mbps (USB 1.0)"; d.SpeedMbps = 1; }
        }

        static void ReadConfiguration(SafeFileHandle h, int port, UsbDevice d)
        {
            byte[] head = GetDescriptor(h, port, 2, 0, 0, 9);
            if (head == null || head.Length < 9) return;
            int total = BitConverter.ToUInt16(head, 2);
            byte[] cfg = total > 9 ? GetDescriptor(h, port, 2, 0, 0, Math.Min(total, 4096)) : head;
            if (cfg == null || cfg.Length < 9) return;

            d.SelfPowered = (cfg[7] & 0x40) != 0;
            d.MaxPowerMilliamps = cfg[8] * (d.Speed >= 3 ? 8 : 2);

            int i = 0;
            while (i + 2 <= cfg.Length)
            {
                int len = cfg[i];
                int type = cfg[i + 1];
                if (len < 2 || i + len > cfg.Length) break;
                if (type == 4 && len >= 9 && cfg[i + 3] == 0)
                {
                    UsbInterface f = new UsbInterface();
                    f.Number = cfg[i + 2];
                    f.Endpoints = cfg[i + 4];
                    f.Class = cfg[i + 5];
                    f.SubClass = cfg[i + 6];
                    f.Protocol = cfg[i + 7];
                    int iInterface = cfg[i + 8];
                    if (iInterface != 0) f.Name = GetString(h, port, iInterface, 0x0409);
                    d.Interfaces.Add(f);
                }
                i += len;
            }
        }

        static byte[] GetDescriptor(SafeFileHandle h, int port, int type, int index, int lang, int length)
        {
            byte[] buf = new byte[12 + length];
            BitConverter.GetBytes(port).CopyTo(buf, 0);
            buf[4] = 0x80;          // device to host
            buf[5] = 6;             // GET_DESCRIPTOR
            BitConverter.GetBytes((ushort)((type << 8) | index)).CopyTo(buf, 6);
            BitConverter.GetBytes((ushort)lang).CopyTo(buf, 8);
            BitConverter.GetBytes((ushort)length).CopyTo(buf, 10);
            int ret;
            if (!DeviceIoControl(h, IOCTL_USB_GET_DESCRIPTOR_FROM_NODE_CONNECTION, buf, buf.Length, buf, buf.Length, out ret, IntPtr.Zero) || ret <= 12)
                return null;
            byte[] data = new byte[ret - 12];
            Array.Copy(buf, 12, data, 0, data.Length);
            return data;
        }

        static string GetString(SafeFileHandle h, int port, int index, int lang)
        {
            if (index == 0) return null;
            byte[] s = GetDescriptor(h, port, 3, index, lang, 255);
            if (s == null || s.Length < 4 || s[1] != 3) return null;
            int len = Math.Min(s[0], s.Length);
            string text = Encoding.Unicode.GetString(s, 2, (len - 2) & ~1).Trim('\0', ' ');
            return text.Length > 0 ? text : null;
        }

        static string NodeString(SafeFileHandle h, uint code, int port)
        {
            byte[] buf = new byte[1024];
            BitConverter.GetBytes(port).CopyTo(buf, 0);
            int ret;
            if (!DeviceIoControl(h, code, buf, buf.Length, buf, buf.Length, out ret, IntPtr.Zero) || ret <= 8) return null;
            return WideString(buf, 8, ret - 8);
        }

        static string RootHubName(string controllerPath)
        {
            using (SafeFileHandle h = CreateFile(controllerPath, GENERIC_WRITE, FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero))
            {
                if (h.IsInvalid) return null;
                byte[] buf = new byte[1024];
                int ret;
                if (!DeviceIoControl(h, IOCTL_USB_GET_ROOT_HUB_NAME, buf, buf.Length, buf, buf.Length, out ret, IntPtr.Zero) || ret <= 4) return null;
                return WideString(buf, 4, ret - 4);
            }
        }

        static string WideString(byte[] b, int offset, int count)
        {
            count = Math.Min(count, b.Length - offset) & ~1;
            if (count <= 0) return null;
            string s = Encoding.Unicode.GetString(b, offset, count);
            int z = s.IndexOf('\0');
            if (z >= 0) s = s.Substring(0, z);
            return s.Length > 0 ? s : null;
        }

        static string Bcd(int v)
        {
            return ((v >> 8) & 0xFF).ToString("X") + "." + (v & 0xFF).ToString("X2");
        }

        static string InterfacePath(IntPtr set, ref SP_DEVICE_INTERFACE_DATA ifd, ref SP_DEVINFO_DATA info)
        {
            int required;
            SetupDiGetDeviceInterfaceDetail(set, ref ifd, IntPtr.Zero, 0, out required, ref info);
            if (required <= 0) return null;
            IntPtr buf = Marshal.AllocHGlobal(required);
            try
            {
                Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                if (!SetupDiGetDeviceInterfaceDetail(set, ref ifd, buf, required, out required, ref info)) return null;
                return Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }

        static string RegistryString(IntPtr set, ref SP_DEVINFO_DATA info, int prop)
        {
            byte[] buf = new byte[2048];
            int type, required;
            if (!SetupDiGetDeviceRegistryProperty(set, ref info, prop, out type, buf, buf.Length, out required)) return null;
            return WideString(buf, 0, Math.Min(required, buf.Length));
        }

        static string InstanceId(IntPtr set, ref SP_DEVINFO_DATA info)
        {
            StringBuilder sb = new StringBuilder(512);
            int required;
            return SetupDiGetDeviceInstanceId(set, ref info, sb, sb.Capacity, out required) ? sb.ToString() : null;
        }

        /// Driver key ("{36fc9e60-...}\0012") -> name and instance ID, for every present device.
        static Dictionary<string, PnpInfo> MapDriverKeys()
        {
            Dictionary<string, PnpInfo> map = new Dictionary<string, PnpInfo>(StringComparer.OrdinalIgnoreCase);
            IntPtr set = SetupDiGetAllClassDevs(IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_ALLCLASSES);
            if (set == INVALID) return map;
            try
            {
                for (int i = 0; ; i++)
                {
                    SP_DEVINFO_DATA info = new SP_DEVINFO_DATA();
                    info.cbSize = Marshal.SizeOf(typeof(SP_DEVINFO_DATA));
                    if (!SetupDiEnumDeviceInfo(set, i, ref info)) break;
                    string key = RegistryString(set, ref info, SPDRP_DRIVER);
                    if (key == null || map.ContainsKey(key)) continue;
                    PnpInfo p = new PnpInfo();
                    p.Name = RegistryString(set, ref info, SPDRP_FRIENDLYNAME) ?? RegistryString(set, ref info, SPDRP_DEVICEDESC);
                    p.InstanceId = InstanceId(set, ref info);
                    map[key] = p;
                }
            }
            finally
            {
                SetupDiDestroyDeviceInfoList(set);
            }
            return map;
        }
    }
}
'@

if (-not ('LucidSoup.UsbScope.Scanner' -as [type])) {
    Add-Type -TypeDefinition $source -Language CSharp
}

$report = [LucidSoup.UsbScope.Scanner]::Scan()
$jsonText = $report | ConvertTo-Json -Depth 40

if ($Json) {
    $jsonText
    exit 0
}

# ---- console view ----

function Write-Part([string]$text, [ConsoleColor]$color) {
    Write-Host $text -ForegroundColor $color -NoNewline
}

$script:deviceCount = 0
$script:warningCount = 0

function Show-Hub($hub, [int]$level) {
    if ($null -eq $hub) { return }
    $pad = '    ' * $level
    foreach ($port in $hub.Ports) {
        $d = $port.Device
        if ($null -eq $d -and -not $All) { continue }

        $tags = @()
        if ($port.Connector) {
            if ($port.Connector.TypeC) { $tags += 'USB-C' }
            if (-not $port.Connector.UserConnectable) { $tags += 'internal' }
        }
        if ($port.Usb30) { $tags += 'USB 3 port' } elseif ($port.Usb20) { $tags += 'USB 2 port' }
        $tagText = if ($tags.Count) { ' [' + ($tags -join ', ') + ']' } else { '' }

        Write-Part ("$pad  Port {0,-2}" -f $port.Index) DarkGray
        Write-Part $tagText DarkCyan
        if ($null -eq $d) {
            Write-Host '  empty' -ForegroundColor DarkGray
            continue
        }
        $script:deviceCount++
        $name = $d.Product
        if (-not $name) { $name = $d.FriendlyName }
        if (-not $name) { $name = 'Unknown device' }
        Write-Host ''
        Write-Part "$pad    $name" Magenta
        Write-Part ("  {0}:{1}" -f $d.VendorId, $d.ProductId) DarkGray
        if ($d.Manufacturer) { Write-Part "  $($d.Manufacturer)" Gray }
        Write-Host ''
        $speedColor = if ($d.SpeedMbps -ge 5000) { 'Green' } elseif ($d.SpeedMbps -ge 480) { 'Cyan' } else { 'Gray' }
        Write-Part "$pad    $($d.SpeedText)" $speedColor
        Write-Part ("   USB {0} device" -f $d.UsbVersion) DarkGray
        if ($d.MaxPowerMilliamps -gt 0) { Write-Part ("   {0} mA" -f $d.MaxPowerMilliamps) DarkGray }
        Write-Host ''
        foreach ($w in $d.Warnings) {
            $script:warningCount++
            Write-Host "$pad    ! $w" -ForegroundColor Yellow
        }
        if ($d.Hub) {
            Write-Host "$pad    $($d.Hub.Type), $($d.Hub.PortCount) ports:" -ForegroundColor DarkMagenta
            Show-Hub $d.Hub ($level + 1)
        }
    }
}

Write-Host ''
Write-Host '  USB SCOPE' -ForegroundColor Magenta -NoNewline
Write-Host "   $($report.Computer)   $($report.Generated)" -ForegroundColor DarkGray
Write-Host ''
foreach ($c in $report.Controllers) {
    Write-Host "  $($c.Name)" -ForegroundColor Cyan -NoNewline
    Write-Host "   $($c.Kind)" -ForegroundColor DarkGray
    if ($c.Error) { Write-Host "    ! $($c.Error)" -ForegroundColor Yellow }
    Show-Hub $c.RootHub 0
    Write-Host ''
}
foreach ($e in $report.Errors) { Write-Host "  ! $e" -ForegroundColor Yellow }
Write-Host ("  {0} devices, {1} warnings." -f $script:deviceCount, $script:warningCount) -ForegroundColor Gray

# ---- files ----

if (-not $OutDir) {
    $OutDir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'USB Scope'
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$jsonPath = Join-Path $OutDir "usb-scope-$stamp.json"
$htmlPath = Join-Path $OutDir "usb-scope-$stamp.html"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($jsonPath, $jsonText, $utf8)

# The HTML report loads its look and its viewer from lucidsoup.com. The data
# stays in this file: nothing is sent anywhere.
$safeJson = $jsonText -replace '</', '<\/'
$title = 'USB Scope - ' + [System.Net.WebUtility]::HtmlEncode($report.Computer)
$html = @"
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>$title</title>
<link rel="stylesheet" href="https://www.lucidsoup.com/lucid.css">
<link rel="stylesheet" href="https://www.lucidsoup.com/usb/scope.css">
</head>
<body class="scope-report">
<main class="wrap"><div id="scope-report"><p class="scope-note">Loading the viewer from lucidsoup.com. Offline? Open the .json file at https://www.lucidsoup.com/usb/ later.</p></div></main>
<script>window.USB_SCOPE_REPORT = $safeJson;</script>
<script src="https://www.lucidsoup.com/usb/scope.js"></script>
<script>if (window.UsbScope) UsbScope.renderReport(window.USB_SCOPE_REPORT, document.getElementById('scope-report'), { standalone: true });</script>
</body>
</html>
"@
[System.IO.File]::WriteAllText($htmlPath, $html, $utf8)

Write-Host ''
Write-Host "  Report: $htmlPath" -ForegroundColor DarkGray
Write-Host "  Data:   $jsonPath" -ForegroundColor DarkGray
Write-Host ''
if (-not $NoBrowser) { Start-Process $htmlPath }
