<#
.SYNOPSIS
    USB Scope: lists every USB device on this computer, with its port, its
    USB 2 / USB 3 speed and its USB-C connector.

.DESCRIPTION
    Reads the USB host controllers, hubs and ports directly from Windows.
    No install and no admin rights. Writes a JSON report and an HTML report
    to Documents\USB Scope, then opens the HTML report.

    Privacy: USB Scope never reads serial numbers, and it does not record the
    computer name or Windows device IDs. It sends nothing over the network.
    The HTML report has its viewer inside it and is blocked from loading
    anything, so opening it makes no network request either.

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
        public bool HasSerial { get; set; }
        public string FriendlyName { get; set; }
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
        public UsbHub RootHub { get; set; }
        public string Error { get; set; }
    }

    public class UsbReport
    {
        public string Tool { get; set; }
        public string Version { get; set; }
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
        public const string ToolVersion = "1.2";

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
        }

        public static UsbReport Scan()
        {
            UsbReport report = new UsbReport();
            report.Tool = "USB Scope";
            report.Version = ToolVersion;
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
            hub.Name = name;
            if (depth > 8) return hub;

            using (SafeFileHandle h = CreateFile(path, GENERIC_WRITE, FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero))
            {
                if (h.IsInvalid)
                {
                    errors.Add("Could not open a hub (error " + Marshal.GetLastWin32Error() + ").");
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
                    catch (Exception e) { errors.Add("Port " + port + ": " + e.Message); }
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
            // On USB 3 ports the older speed field can say High speed while the
            // V2 flags say SuperSpeed. The V2 flags are right.
            if (d.SuperSpeed && d.Speed < 3) d.Speed = 3;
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
                // Privacy: the serial number is never read. Only whether one exists.
                d.HasSerial = iSerial != 0;
                ReadConfiguration(h, port, d);
            }

            string key = NodeString(h, IOCTL_USB_GET_NODE_CONNECTION_DRIVERKEY_NAME, port);
            PnpInfo pnp;
            if (key != null && map.TryGetValue(key, out pnp))
            {
                d.FriendlyName = pnp.Name;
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

        /// Driver key ("{36fc9e60-...}\0012") -> device name, for every present device.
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
Write-Host "   $($report.Generated)" -ForegroundColor DarkGray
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

# The HTML report carries its own viewer. Its security policy blocks every
# network request, so the report works offline and cannot send anything.
$safeJson = $jsonText -replace '</', '<\/' -replace '<!--', '<\!--'
$css = @'
/* USB Scope: shared by /usb/ and the HTML report the Windows tool writes. */
.scope-report { margin: 0; font-family: Arial, sans-serif; line-height: 1.5; color: var(--lucid-ink, #fff);
    background: var(--lucid-bg, #06060b); min-height: 100vh; }
.scope-report .wrap, .scope-page .wrap { max-width: 1060px; margin: 0 auto; padding: 2.2rem 1.4rem 5rem; }
.scope-note { color: var(--lucid-ink-dim, #aaa); font-size: .9rem; }

.scope-head { text-align: center; margin-bottom: 1.8rem; }
@media (max-width: 640px) { .scope-head { padding-top: var(--lucid-chrome-clear, 41px); } }
.scope-title {
    font-family: var(--lucid-display, 'Orbitron', monospace); font-weight: 900; margin: 0;
    font-size: clamp(1.6rem, 5vw, 2.6rem); letter-spacing: .08em; text-transform: uppercase;
    background: linear-gradient(90deg, var(--lucid-accent-3, #d44fb0), var(--lucid-accent, #9b7bff), var(--lucid-accent-2, #8ae04b), var(--lucid-focal, #6fe3e8), var(--lucid-accent-3, #d44fb0));
    background-size: 300% 100%; -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
    animation: scope-hue 14s linear infinite;
}
@keyframes scope-hue { to { background-position: 300% 0; } }
.scope-sub { color: var(--lucid-ink-dim, #aaa); font-size: .92rem; margin-top: .6rem; }
.scope-sub code, .scope-mono { font-family: var(--lucid-mono, ui-monospace, monospace); }

.scope-panel {
    background: var(--lucid-pane, rgba(18, 14, 32, .55)); border: 1px solid var(--lucid-pane-edge, rgba(155, 123, 255, .22));
    border-radius: var(--lucid-pane-radius, 18px); box-shadow: var(--lucid-pane-glow, none);
    -webkit-backdrop-filter: blur(7px); backdrop-filter: blur(7px); padding: 1.3rem; margin-bottom: 1.3rem;
}
.scope-panel h2 {
    font-size: .72rem; text-transform: uppercase; letter-spacing: .18em; color: var(--lucid-ink-label, #b49cff);
    margin: 0 0 1rem; display: flex; align-items: center; gap: .6rem; flex-wrap: wrap;
}
.scope-panel h2 .grow { flex: 1; }
.scope-panel h2 .kind { color: var(--lucid-ink-faint, #888); letter-spacing: .1em; }

.scope-stats { display: flex; flex-wrap: wrap; gap: .7rem; justify-content: center; margin-bottom: 1.4rem; }
.scope-stat { padding: .55rem 1rem; border-radius: 12px; background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.08); text-align: center; min-width: 110px; }
.scope-stat b { display: block; font-size: 1.4rem; font-family: var(--lucid-mono, monospace); }
.scope-stat span { font-size: .66rem; text-transform: uppercase; letter-spacing: .14em; color: var(--lucid-ink-faint, #888); }
.scope-stat.warn b { color: #ffd34d; }

.scope-tools { display: flex; gap: .8rem; flex-wrap: wrap; align-items: center; margin-bottom: 1.2rem; }
.scope-tools input[type=search] {
    flex: 1; min-width: 200px; font: inherit; font-size: .92rem; color: #fff; background: rgba(0,0,0,.42);
    border: 1px solid var(--lucid-pane-edge, rgba(155,123,255,.25)); border-radius: 9px; padding: .55rem .75rem; outline: none;
}
.scope-tools label { font-size: .84rem; color: var(--lucid-ink-dim, #aaa); display: flex; gap: .4rem; align-items: center; }

.scope-btn {
    font: inherit; font-size: .86rem; font-weight: bold; cursor: pointer; color: #fff; text-decoration: none; display: inline-block;
    border: 1px solid rgba(155, 123, 255, .6); border-radius: 10px; padding: .6rem 1.05rem;
    background: linear-gradient(135deg, rgba(155, 123, 255, .24), rgba(212, 79, 176, .16));
}
.scope-btn:hover { border-color: var(--lucid-accent-2, #8ae04b); }
.scope-btn.ghost { background: rgba(255,255,255,.04); border-color: rgba(255,255,255,.16); font-weight: normal; padding: .35rem .7rem; font-size: .76rem; }
.scope-btn:disabled { opacity: .45; cursor: not-allowed; }

/* ports and devices */
.scope-ports { list-style: none; margin: 0; padding: 0; }
.scope-ports .scope-ports { margin-left: 1.3rem; padding-left: .9rem; border-left: 1px dashed rgba(155,123,255,.3); }
.scope-port { margin: .55rem 0; }
.scope-port.empty { display: inline-block; margin: .2rem .35rem .2rem 0; }
.scope-portlabel { font-family: var(--lucid-mono, monospace); font-size: .72rem; color: var(--lucid-ink-faint, #888); margin-bottom: .25rem; }
.scope-port.empty .scope-portlabel { margin: 0; padding: .25rem .55rem; border-radius: 99px; border: 1px solid rgba(255,255,255,.08); }

.scope-dev {
    position: relative; border-radius: 14px; padding: .9rem 1rem .9rem 1.25rem; background: rgba(255,255,255,.035);
    border: 1px solid rgba(255,255,255,.08); overflow: hidden;
}
.scope-dev::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: var(--tier, #666); box-shadow: 0 0 14px var(--tier, #666); }
.scope-dev.t1 { --tier: #8a8a99; } .scope-dev.t2 { --tier: var(--lucid-focal, #6fe3e8); }
.scope-dev.t3 { --tier: var(--lucid-accent, #9b7bff); } .scope-dev.t4 { --tier: var(--lucid-accent-2, #8ae04b); }
.scope-dev.has-warn { border-color: rgba(255, 211, 77, .45); }
.scope-dev h3 { margin: 0; font-size: 1.02rem; display: flex; gap: .5rem; align-items: baseline; flex-wrap: wrap; }
.scope-dev h3 .ids { font-family: var(--lucid-mono, monospace); font-size: .74rem; color: var(--lucid-ink-faint, #888); font-weight: normal; }
.scope-dev .who { font-size: .84rem; color: var(--lucid-ink-dim, #aaa); margin: .15rem 0 .5rem; }
.scope-badges { display: flex; flex-wrap: wrap; gap: .35rem; }
.scope-badge {
    font-family: var(--lucid-mono, monospace); font-size: .68rem; letter-spacing: .04em; padding: .2rem .55rem;
    border-radius: 99px; border: 1px solid rgba(255,255,255,.14); color: rgba(255,255,255,.85); background: rgba(255,255,255,.04);
}
.scope-badge.speed { color: #000; border-color: transparent; background: var(--tier, #888); font-weight: bold; }
.scope-badge.typec { border-color: var(--lucid-accent-3, #d44fb0); color: #ffc6ee; }
.scope-badge.cls { border-color: rgba(111, 227, 232, .35); color: #c9fbfd; }
.scope-warn { margin: .6rem 0 0; padding: .5rem .7rem; border-radius: 9px; font-size: .84rem;
    background: rgba(255, 211, 77, .08); border: 1px solid rgba(255, 211, 77, .4); color: #ffeeb5; }
.scope-more { margin-top: .5rem; font-size: .78rem; color: var(--lucid-ink-faint, #888); }
.scope-more summary { cursor: pointer; }
.scope-more dl { display: grid; grid-template-columns: max-content 1fr; gap: .2rem .9rem; margin: .5rem 0 0; }
.scope-more dt { color: var(--lucid-ink-label, #b49cff); }
.scope-more dd { margin: 0; font-family: var(--lucid-mono, monospace); word-break: break-all; color: var(--lucid-ink-dim, #bbb); }
.scope-reveal { cursor: pointer; border-bottom: 1px dotted currentColor; }

.scope-drop {
    border: 2px dashed rgba(155, 123, 255, .45); border-radius: 16px; padding: 1.6rem; text-align: center;
    color: var(--lucid-ink-dim, #aaa); transition: border-color .2s, background .2s;
}
.scope-drop.over { border-color: var(--lucid-accent-2, #8ae04b); background: rgba(138, 224, 75, .06); }
.scope-steps { margin: .4rem 0 0 1.2rem; padding: 0; }
.scope-steps li { margin: .35rem 0; font-size: .9rem; color: var(--lucid-ink-dim, #bbb); }
.scope-tabs { display: flex; gap: .5rem; justify-content: center; margin-bottom: 1.4rem; flex-wrap: wrap; }
.scope-tabs button[aria-selected=true] { border-color: var(--lucid-accent-2, #8ae04b); box-shadow: 0 0 14px rgba(138, 224, 75, .35); }
.scope-msg { margin-top: .8rem; font-size: .86rem; color: #ffd1ef; }
@media (prefers-reduced-motion: reduce) { .scope-title { animation: none; } }
'@
$viewer = @'
/* USB Scope viewer.
 *
 * UsbScope.renderReport(report, element, options)  draws a report from the Windows tool.
 * UsbScope.live(element)                            WebUSB / WebHID / Web Serial in this browser.
 *
 * Every value from a report or a device goes into the page as text, never as HTML.
 */
(function () {
    'use strict';

    var VENDORS = {
        '03EB': 'Atmel', '03F0': 'HP', '0403': 'FTDI', '0424': 'Microchip (SMSC)', '045E': 'Microsoft', '046A': 'Cherry',
        '046D': 'Logitech', '0483': 'STMicroelectronics', '0499': 'Yamaha', '04A9': 'Canon', '04B0': 'Nikon', '04B4': 'Cypress',
        '04CA': 'Lite-On', '04D9': 'Holtek', '04E8': 'Samsung', '04F2': 'Chicony', '0582': 'Roland', '05AC': 'Apple',
        '05C6': 'Qualcomm', '05E3': 'Genesys Logic', '067B': 'Prolific', '0781': 'SanDisk', '0846': 'Netgear', '08BB': 'Texas Instruments',
        '090C': 'Silicon Motion', '0951': 'Kingston', '09DA': 'A4Tech', '09E8': 'Akai Professional', '0A12': 'Cambridge Silicon Radio',
        '0A5C': 'Broadcom', '0B05': 'ASUS', '0B95': 'ASIX', '0BC2': 'Seagate', '0BDA': 'Realtek', '0C45': 'Microdia',
        '0CF3': 'Qualcomm Atheros', '0D28': 'Arm mbed', '0D8C': 'C-Media', '0E8D': 'MediaTek', '0FD9': 'Elgato', '1050': 'Yubico',
        '1058': 'Western Digital', '10C4': 'Silicon Labs', '1209': 'pid.codes (open hardware)', '1235': 'Focusrite', '12D1': 'Huawei',
        '13FE': 'Phison', '1366': 'SEGGER', '1397': 'Behringer', '152D': 'JMicron', '1532': 'Razer', '16C0': 'Van Ooijen (Teensy, V-USB)',
        '174C': 'ASMedia', '17CC': 'Native Instruments', '17EF': 'Lenovo', '18D1': 'Google', '1A40': 'Terminus Technology',
        '1A86': 'QinHeng (CH340)', '1B1C': 'Corsair', '1B21': 'ASMedia', '1BCF': 'Sunplus', '1C75': 'Arturia', '1D50': 'OpenMoko (open source)',
        '1D6B': 'Linux Foundation', '1FC9': 'NXP', '2109': 'VIA Labs', '2341': 'Arduino', '22B8': 'Motorola', '2357': 'TP-Link',
        '239A': 'Adafruit', '258A': 'Sinowealth', '2717': 'Xiaomi', '2982': 'Ableton', '28DE': 'Valve', '2A70': 'OnePlus',
        '2C7C': 'Quectel', '2CA3': 'DJI', '2E8A': 'Raspberry Pi', '303A': 'Espressif', '32AC': 'Framework', '413C': 'Dell',
        '8086': 'Intel', '8087': 'Intel', '057E': 'Nintendo', '054C': 'Sony', '0FCE': 'Sony Mobile', '1415': 'Nam Tai (PlayStation Eye)'
    };

    var CLASSES = {
        0x00: 'Defined per interface', 0x01: 'Audio', 0x02: 'Communications (CDC)', 0x03: 'HID (keyboard, mouse, controller)',
        0x05: 'Physical', 0x06: 'Image (camera, scanner)', 0x07: 'Printer', 0x08: 'Mass storage', 0x09: 'Hub',
        0x0A: 'CDC data', 0x0B: 'Smart card', 0x0D: 'Content security', 0x0E: 'Video', 0x0F: 'Personal healthcare',
        0x10: 'Audio/Video', 0x11: 'Billboard (USB-C alternate mode)', 0x12: 'USB-C bridge', 0x13: 'Bulk display',
        0x14: 'MCTP', 0x3C: 'I3C', 0xDC: 'Diagnostic', 0xE0: 'Wireless (Bluetooth)', 0xEF: 'Miscellaneous',
        0xFE: 'Application specific (firmware update)', 0xFF: 'Vendor specific'
    };

    var HID_USAGES = {
        '1:2': 'Mouse', '1:4': 'Joystick', '1:5': 'Gamepad', '1:6': 'Keyboard', '1:7': 'Keypad', '1:8': 'Multi-axis controller',
        '12:1': 'Consumer control (media keys)', '13:1': 'Digitizer', '13:2': 'Pen', '13:4': 'Touch screen', '13:5': 'Touchpad',
        '11:5': 'Telephony headset', '32:1': 'Sensor'
    };

    function hex4(n) { return ('0000' + (Number(n) >>> 0).toString(16).toUpperCase()).slice(-4); }
    function vendorName(vid) { return VENDORS[String(vid || '').toUpperCase()] || ''; }
    function className(c) { return CLASSES[c] || ('Class 0x' + ('0' + (Number(c) || 0).toString(16)).slice(-2).toUpperCase()); }

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = String(text);
        return n;
    }
    function badge(text, cls) { return el('span', 'scope-badge' + (cls ? ' ' + cls : ''), text); }

    function tier(mbps) {
        if (mbps >= 10000) return 't4';
        if (mbps >= 5000) return 't3';
        if (mbps >= 480) return 't2';
        return 't1';
    }
    function shortSpeed(mbps) {
        if (mbps >= 10000) return '10-20 Gbps';
        if (mbps >= 5000) return '5 Gbps';
        if (mbps >= 480) return '480 Mbps';
        if (mbps >= 12) return '12 Mbps';
        return '1.5 Mbps';
    }

    function list(x) { return Array.isArray(x) ? x : (x == null ? [] : [x]); }

    // ---------------------------------------------------------------- report

    function walk(report, fn) {
        list(report.Controllers).forEach(function (c) {
            (function hub(h, depth) {
                if (!h) return;
                list(h.Ports).forEach(function (p) {
                    fn(p, c, depth);
                    if (p.Device && p.Device.Hub) hub(p.Device.Hub, depth + 1);
                });
            })(c.RootHub, 0);
        });
    }

    function deviceName(d) {
        return d.Product || d.FriendlyName || (vendorName(d.VendorId) ? vendorName(d.VendorId) + ' device' : 'Unknown device');
    }

    function deviceCard(d, port) {
        var warn = list(d.Warnings);
        var card = el('div', 'scope-dev ' + tier(d.SpeedMbps) + (warn.length ? ' has-warn' : ''));
        var h = el('h3');
        h.appendChild(el('span', null, deviceName(d)));
        h.appendChild(el('span', 'ids', (d.VendorId || '????') + ':' + (d.ProductId || '????')));
        card.appendChild(h);

        var who = [];
        var maker = d.Manufacturer || vendorName(d.VendorId);
        if (maker) who.push(maker);
        if (d.FriendlyName && d.FriendlyName !== deviceName(d)) who.push(d.FriendlyName);
        if (d.UsbVersion) who.push('USB ' + d.UsbVersion + ' device');
        card.appendChild(el('div', 'who', who.join(' \u00b7 ')));

        var b = el('div', 'scope-badges');
        var sp = badge(d.SpeedText || shortSpeed(d.SpeedMbps), 'speed');
        b.appendChild(sp);
        var conn = port && port.Connector;
        if (conn && conn.TypeC) b.appendChild(badge('USB-C', 'typec'));
        if (conn && conn.UserConnectable === false) b.appendChild(badge('internal'));
        if (d.IsHub) b.appendChild(badge('hub'));
        if (d.MaxPowerMilliamps) b.appendChild(badge((d.SelfPowered ? 'own power \u00b7 ' : '') + d.MaxPowerMilliamps + ' mA'));
        var seen = {};
        var ifs = list(d.Interfaces);
        if (d.IsHub) seen[0x09] = 1;
        if (d.Class && d.Class !== 0xEF && d.Class !== 0 && !seen[d.Class]) { seen[d.Class] = 1; b.appendChild(badge(className(d.Class), 'cls')); }
        ifs.forEach(function (f) {
            if (seen[f.Class]) return;
            seen[f.Class] = 1;
            b.appendChild(badge(className(f.Class), 'cls'));
        });
        card.appendChild(b);

        warn.forEach(function (w) { card.appendChild(el('p', 'scope-warn', w)); });
        if (seen[0x11]) {
            card.appendChild(el('p', 'scope-warn', 'A Billboard device means a USB-C device asked for an alternate mode (for example DisplayPort) and did not get it. Check the cable and that the port supports that mode.'));
        }

        var more = el('details', 'scope-more');
        more.appendChild(el('summary', null, 'Details'));
        var dl = el('dl');
        function row(k, v) {
            if (v == null || v === '') return;
            dl.appendChild(el('dt', null, k));
            dl.appendChild(el('dd', null, v));
        }
        row('Speed', d.SpeedText);
        row('Device class', d.Class != null ? className(d.Class) + ' (' + d.Class + '/' + d.SubClass + '/' + d.Protocol + ')' : null);
        row('Firmware', d.DeviceVersion);
        row('USB 3 capable', d.SuperSpeedCapable ? 'yes' + (d.SuperSpeedPlusCapable ? ', 10 Gbps or more' : '') : 'no');
        row('Address', d.Address);
        ifs.forEach(function (f) {
            row('Interface ' + f.Number, className(f.Class) + (f.Name ? ' \u00b7 ' + f.Name : '') + ' \u00b7 ' + f.Endpoints + ' endpoints');
        });
        if (conn && conn.CompanionPort) row('Paired port', 'port ' + conn.CompanionPort + ' (the other half of the same socket)');
        row('Serial number', d.HasSerial ? 'has one (not read: USB Scope never collects serial numbers)' : null);
        more.appendChild(dl);
        card.appendChild(more);
        return card;
    }

    function portLabel(p) {
        var parts = ['Port ' + p.Index];
        var c = p.Connector;
        if (c && c.TypeC) parts.push('USB-C');
        if (p.Usb30) parts.push('USB 3'); else if (p.Usb20) parts.push('USB 2'); else if (p.Usb11) parts.push('USB 1.1');
        if (c && c.UserConnectable === false) parts.push('internal');
        if (!p.Device && p.Status && p.Status !== 'Empty') parts.push(p.Status);
        else if (!p.Device) parts.push('empty');
        return parts.join(' \u00b7 ');
    }

    function hubList(hub, opts) {
        var ul = el('ul', 'scope-ports');
        list(hub && hub.Ports).forEach(function (p) {
            var d = p.Device;
            if (!d && !opts.empty) return;
            if (d && opts.query && !matches(d, opts.query)) {
                if (!(d.Hub && hasMatch(d.Hub, opts.query))) return;
            }
            var li = el('li', 'scope-port' + (d ? '' : ' empty'));
            li.appendChild(el('div', 'scope-portlabel', portLabel(p)));
            if (d) {
                li.appendChild(deviceCard(d, p));
                if (d.Hub) li.appendChild(hubList(d.Hub, opts));
            }
            ul.appendChild(li);
        });
        return ul;
    }

    function matches(d, q) {
        var hay = [deviceName(d), d.Manufacturer, d.FriendlyName, vendorName(d.VendorId), d.VendorId, d.ProductId,
                   d.VendorId + ':' + d.ProductId, d.SpeedText].join(' ').toLowerCase();
        return hay.indexOf(q) >= 0;
    }
    function hasMatch(hub, q) {
        return list(hub.Ports).some(function (p) {
            return p.Device && (matches(p.Device, q) || (p.Device.Hub && hasMatch(p.Device.Hub, q)));
        });
    }

    function renderReport(report, root, options) {
        options = options || {};
        root.innerHTML = '';
        if (!report || !report.Controllers) {
            root.appendChild(el('p', 'scope-note', 'This is not a USB Scope report.'));
            return;
        }

        if (options.standalone) {
            var head = el('header', 'scope-head');
            head.appendChild(el('h1', 'scope-title', 'USB Scope'));
            head.appendChild(el('p', 'scope-sub', 'This PC \u00b7 ' + (report.Generated || '') + ' \u00b7 ' + (report.Windows || '')));
            root.appendChild(head);
        } else {
            root.appendChild(el('p', 'scope-sub', 'Report from ' + (report.Generated || 'a USB Scope scan')));
        }

        var n = 0, usb3 = 0, typec = 0, warns = 0, slow = [];
        walk(report, function (p) {
            if (p.Connector && p.Connector.TypeC && p.Connector.UserConnectable !== false) typec++;
            var d = p.Device;
            if (!d) return;
            if (!d.IsHub || d.Product) n++;
            if (d.SpeedMbps >= 5000) usb3++;
            var w = list(d.Warnings).length;
            warns += w;
            if (w) slow.push(d);
        });
        var stats = el('div', 'scope-stats');
        [[n, 'devices'], [usb3, 'on USB 3'], [typec, 'USB-C ports'], [warns, 'warnings']].forEach(function (s, i) {
            var box = el('div', 'scope-stat' + (i === 3 && s[0] ? ' warn' : ''));
            box.appendChild(el('b', null, s[0]));
            box.appendChild(el('span', null, s[1]));
            stats.appendChild(box);
        });
        root.appendChild(stats);

        if (slow.length) {
            var wp = el('section', 'scope-panel');
            wp.appendChild(el('h2', null, 'Check these'));
            slow.forEach(function (d) {
                var p = el('p', 'scope-warn');
                p.appendChild(el('b', null, deviceName(d) + ': '));
                p.appendChild(document.createTextNode(list(d.Warnings).join(' ')));
                wp.appendChild(p);
            });
            root.appendChild(wp);
        }

        var tools = el('div', 'scope-tools');
        var q = el('input');
        q.type = 'search';
        q.placeholder = 'Find a device (name, maker, 046D:C52B \u2026)';
        q.setAttribute('aria-label', 'Find a device');
        var lab = el('label');
        var cb = el('input');
        cb.type = 'checkbox';
        lab.appendChild(cb);
        lab.appendChild(document.createTextNode('Show empty ports'));
        tools.appendChild(q);
        tools.appendChild(lab);
        root.appendChild(tools);

        var body = el('div');
        root.appendChild(body);

        function draw() {
            body.innerHTML = '';
            var opts = { empty: cb.checked, query: q.value.trim().toLowerCase() };
            list(report.Controllers).forEach(function (c) {
                var panel = el('section', 'scope-panel');
                var h = el('h2');
                h.appendChild(el('span', 'grow', c.Name || 'USB controller'));
                h.appendChild(el('span', 'kind', c.Kind || ''));
                panel.appendChild(h);
                if (c.Error) panel.appendChild(el('p', 'scope-warn', c.Error));
                var ul = hubList(c.RootHub, opts);
                if (!ul.children.length) panel.appendChild(el('p', 'scope-note', opts.query ? 'No match here.' : 'Nothing plugged in.'));
                else panel.appendChild(ul);
                body.appendChild(panel);
            });
            list(report.Errors).forEach(function (e) { body.appendChild(el('p', 'scope-warn', e)); });
        }
        q.addEventListener('input', draw);
        cb.addEventListener('change', draw);
        draw();
    }

    // ---------------------------------------------------------------- live

    function usbVersionText(d) {
        var v = d.usbVersionMajor + '.' + d.usbVersionMinor + (d.usbVersionSubminor ? d.usbVersionSubminor : '');
        if (d.usbVersionMajor >= 3) return 'USB ' + v + ' device \u00b7 SuperSpeed capable';
        if (d.usbVersionMajor === 2) return 'USB ' + v + ' device \u00b7 up to 480 Mbps';
        return 'USB ' + v + ' device';
    }

    function liveUsbCard(d, onForget) {
        var vid = hex4(d.vendorId), pid = hex4(d.productId);
        var card = el('div', 'scope-dev ' + (d.usbVersionMajor >= 3 ? 't3' : 't2'));
        var h = el('h3');
        h.appendChild(el('span', null, d.productName || (vendorName(vid) ? vendorName(vid) + ' device' : 'USB device')));
        h.appendChild(el('span', 'ids', vid + ':' + pid));
        card.appendChild(h);
        card.appendChild(el('div', 'who', [d.manufacturerName || vendorName(vid), usbVersionText(d)].filter(Boolean).join(' \u00b7 ')));

        var b = el('div', 'scope-badges');
        b.appendChild(badge('WebUSB'));
        var seen = {};
        if (d.deviceClass) { seen[d.deviceClass] = 1; b.appendChild(badge(className(d.deviceClass), 'cls')); }
        var rows = [];
        (d.configurations || []).forEach(function (cfg) {
            (cfg.interfaces || []).forEach(function (itf) {
                var alt = itf.alternates && itf.alternates[0];
                if (!alt) return;
                if (!seen[alt.interfaceClass]) { seen[alt.interfaceClass] = 1; b.appendChild(badge(className(alt.interfaceClass), 'cls')); }
                var eps = (alt.endpoints || []).map(function (e) {
                    return e.direction + ' ' + e.type + ' ' + e.packetSize + 'B';
                }).join(', ');
                rows.push(['Interface ' + itf.interfaceNumber,
                    className(alt.interfaceClass) + (alt.interfaceName ? ' \u00b7 ' + alt.interfaceName : '') + (eps ? ' \u00b7 ' + eps : '')]);
            });
        });
        card.appendChild(b);

        var more = el('details', 'scope-more');
        more.appendChild(el('summary', null, 'Details'));
        var dl = el('dl');
        function row(k, v) { if (v == null || v === '') return; dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', null, v)); }
        row('Device class', className(d.deviceClass) + ' (' + d.deviceClass + '/' + d.deviceSubclass + '/' + d.deviceProtocol + ')');
        row('Firmware', d.deviceVersionMajor + '.' + d.deviceVersionMinor + d.deviceVersionSubminor);
        row('Configurations', (d.configurations || []).length);
        rows.forEach(function (r) { row(r[0], r[1]); });
        row('Serial number', d.serialNumber ? 'has one (not shown)' : null);
        more.appendChild(dl);
        card.appendChild(more);
        card.appendChild(el('p', 'scope-more', 'A web page cannot see the link speed or the port. For that, use USB Scope for Windows.'));

        if (d.forget) {
            var f = el('button', 'scope-btn ghost', 'Forget');
            f.type = 'button';
            f.addEventListener('click', function () { d.forget().then(onForget, onForget); });
            card.appendChild(f);
        }
        return card;
    }

    function liveHidCard(d) {
        var vid = hex4(d.vendorId), pid = hex4(d.productId);
        var card = el('div', 'scope-dev t2');
        var h = el('h3');
        h.appendChild(el('span', null, d.productName || 'HID device'));
        h.appendChild(el('span', 'ids', vid + ':' + pid));
        card.appendChild(h);
        card.appendChild(el('div', 'who', vendorName(vid) || 'HID'));
        var b = el('div', 'scope-badges');
        b.appendChild(badge('WebHID'));
        (d.collections || []).forEach(function (c) {
            var name = HID_USAGES[c.usagePage + ':' + c.usage] ||
                (c.usagePage >= 0xFF00 ? 'Vendor collection' : 'Usage page 0x' + c.usagePage.toString(16) + ' / 0x' + c.usage.toString(16));
            b.appendChild(badge(name, 'cls'));
        });
        card.appendChild(b);
        return card;
    }

    function liveSerialCard(port) {
        var info = port.getInfo ? port.getInfo() : {};
        var card = el('div', 'scope-dev t2');
        var h = el('h3');
        var vid = info.usbVendorId != null ? hex4(info.usbVendorId) : null;
        h.appendChild(el('span', null, vid ? (vendorName(vid) || 'USB') + ' serial port' : 'Serial port'));
        if (vid) h.appendChild(el('span', 'ids', vid + ':' + hex4(info.usbProductId)));
        card.appendChild(h);
        var b = el('div', 'scope-badges');
        b.appendChild(badge('Web Serial'));
        if (vid === '1A86' || vid === '10C4' || vid === '0403' || vid === '067B') b.appendChild(badge('USB to serial chip', 'cls'));
        if (vid === '303A') b.appendChild(badge('ESP32', 'cls'));
        if (vid === '2E8A') b.appendChild(badge('Raspberry Pi Pico', 'cls'));
        if (vid === '2341') b.appendChild(badge('Arduino', 'cls'));
        card.appendChild(b);
        return card;
    }

    function live(root) {
        root.innerHTML = '';
        var hasUsb = !!navigator.usb, hasHid = !!navigator.hid, hasSerial = !!navigator.serial;

        var bar = el('div', 'scope-tools');
        function button(text, ok, fn) {
            var bt = el('button', 'scope-btn', text);
            bt.type = 'button';
            bt.disabled = !ok;
            bt.addEventListener('click', fn);
            bar.appendChild(bt);
        }
        var msg = el('p', 'scope-msg');
        var out = el('div');

        function fail(e) {
            if (e && e.name === 'NotFoundError') return;   // the person closed the picker
            msg.textContent = (e && e.message) || String(e);
        }

        button('Pick a USB device', hasUsb, function () {
            msg.textContent = '';
            navigator.usb.requestDevice({ filters: [] }).then(refresh, fail);
        });
        button('Pick a HID device', hasHid, function () {
            msg.textContent = '';
            navigator.hid.requestDevice({ filters: [] }).then(function (list) {
                list.forEach(function (d) { out.prepend(liveHidCard(d)); });
            }, fail);
        });
        button('Pick a serial port', hasSerial, function () {
            msg.textContent = '';
            navigator.serial.requestPort().then(function (p) { out.prepend(liveSerialCard(p)); }, fail);
        });
        root.appendChild(bar);

        if (!hasUsb && !hasHid && !hasSerial) {
            root.appendChild(el('p', 'scope-warn', 'This browser has no WebUSB, WebHID or Web Serial. Use Chrome or Edge on a computer.'));
            return;
        }
        root.appendChild(el('p', 'scope-note',
            'The browser shows a list of devices. Pick one; the page reads its descriptors. ' +
            'Keyboards, mice and storage may be hidden from WebUSB by the browser: try the HID picker for input devices.'));
        root.appendChild(msg);
        root.appendChild(out);

        function refresh() {
            if (!hasUsb) return;
            navigator.usb.getDevices().then(function (list) {
                Array.prototype.slice.call(out.querySelectorAll('.usb-live')).forEach(function (n) { n.remove(); });
                list.forEach(function (d) {
                    var card = liveUsbCard(d, refresh);
                    card.classList.add('usb-live');
                    out.prepend(card);
                });
            }, fail);
        }
        if (hasUsb) {
            navigator.usb.addEventListener('connect', refresh);
            navigator.usb.addEventListener('disconnect', refresh);
            refresh();
        }
    }

    window.UsbScope = {
        renderReport: renderReport,
        live: live,
        vendorName: vendorName,
        className: className
    };
})();
'@
$base = 'body.scope-report{background:radial-gradient(1200px 600px at 20% -10%,rgba(155,123,255,.18),transparent 60%),radial-gradient(900px 500px at 100% 0,rgba(212,79,176,.14),transparent 60%),#06060b;}'
$html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src ''none''; style-src ''unsafe-inline''; script-src ''unsafe-inline''; img-src data:; base-uri ''none''; form-action ''none''">' +
    '<meta name="referrer" content="no-referrer">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>USB Scope report</title>' +
    '<style>' + $css + $base + '</style></head>' +
    '<body class="scope-report"><main class="wrap"><div id="scope-report"></div></main>' +
    '<script>window.USB_SCOPE_REPORT = ' + $safeJson + ';</script>' +
    '<script>' + $viewer + '</script>' +
    '<script>UsbScope.renderReport(window.USB_SCOPE_REPORT, document.getElementById(''scope-report''), { standalone: true });</script>' +
    '</body></html>'
[System.IO.File]::WriteAllText($htmlPath, $html, $utf8)

Write-Host ''
Write-Host "  Report: $htmlPath" -ForegroundColor DarkGray
Write-Host "  Data:   $jsonPath" -ForegroundColor DarkGray
Write-Host ''
if (-not $NoBrowser) { Start-Process $htmlPath }
