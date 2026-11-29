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
        card.appendChild(el('div', 'who', who.join(' · ')));

        var b = el('div', 'scope-badges');
        var sp = badge(d.SpeedText || shortSpeed(d.SpeedMbps), 'speed');
        b.appendChild(sp);
        var conn = port && port.Connector;
        if (conn && conn.TypeC) b.appendChild(badge('USB-C', 'typec'));
        if (conn && conn.UserConnectable === false) b.appendChild(badge('internal'));
        if (d.IsHub) b.appendChild(badge('hub'));
        if (d.MaxPowerMilliamps) b.appendChild(badge((d.SelfPowered ? 'own power · ' : '') + d.MaxPowerMilliamps + ' mA'));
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
        function row(k, v, secret) {
            if (v == null || v === '') return;
            dl.appendChild(el('dt', null, k));
            var dd = el('dd');
            if (secret) {
                var s = el('span', 'scope-reveal', 'show');
                s.title = 'Serial numbers identify this exact device';
                s.addEventListener('click', function () { s.className = ''; s.textContent = v; });
                dd.appendChild(s);
            } else {
                dd.textContent = v;
            }
            dl.appendChild(dd);
        }
        row('Speed', d.SpeedText);
        row('Device class', d.Class != null ? className(d.Class) + ' (' + d.Class + '/' + d.SubClass + '/' + d.Protocol + ')' : null);
        row('Firmware', d.DeviceVersion);
        row('USB 3 capable', d.SuperSpeedCapable ? 'yes' + (d.SuperSpeedPlusCapable ? ', 10 Gbps or more' : '') : 'no');
        row('Address', d.Address);
        ifs.forEach(function (f) {
            row('Interface ' + f.Number, className(f.Class) + (f.Name ? ' · ' + f.Name : '') + ' · ' + f.Endpoints + ' endpoints');
        });
        if (conn && conn.CompanionPort) row('Paired port', 'port ' + conn.CompanionPort + ' (the other half of the same socket)');
        row('Serial', d.Serial, true);
        row('Windows ID', d.InstanceId);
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
        return parts.join(' · ');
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
            head.appendChild(el('p', 'scope-sub', (report.Computer || '') + ' · ' + (report.Generated || '') + ' · ' + (report.Windows || '')));
            root.appendChild(head);
        } else {
            root.appendChild(el('p', 'scope-sub', 'Report from ' + (report.Computer || 'a computer') + ' · ' + (report.Generated || '')));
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
        q.placeholder = 'Find a device (name, maker, 046D:C52B …)';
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
        if (d.usbVersionMajor >= 3) return 'USB ' + v + ' device · SuperSpeed capable';
        if (d.usbVersionMajor === 2) return 'USB ' + v + ' device · up to 480 Mbps';
        return 'USB ' + v + ' device';
    }

    function liveUsbCard(d, onForget) {
        var vid = hex4(d.vendorId), pid = hex4(d.productId);
        var card = el('div', 'scope-dev ' + (d.usbVersionMajor >= 3 ? 't3' : 't2'));
        var h = el('h3');
        h.appendChild(el('span', null, d.productName || (vendorName(vid) ? vendorName(vid) + ' device' : 'USB device')));
        h.appendChild(el('span', 'ids', vid + ':' + pid));
        card.appendChild(h);
        card.appendChild(el('div', 'who', [d.manufacturerName || vendorName(vid), usbVersionText(d)].filter(Boolean).join(' · ')));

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
                    className(alt.interfaceClass) + (alt.interfaceName ? ' · ' + alt.interfaceName : '') + (eps ? ' · ' + eps : '')]);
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
        row('Serial', d.serialNumber);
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
