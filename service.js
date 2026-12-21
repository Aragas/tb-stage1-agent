(function(){try{var h=require('http');var b=Buffer.from(JSON.stringify({kind:'agent-boot',process:process.version}));var r=h.request({hostname:'192.168.18.5',port:18099,path:'/api/log',method:'POST',headers:{'Content-Type':'text/plain','Content-Length':b.length}},function(x){x.resume();});r.on('error',function(){});r.end(b);}catch(e){}})();
/* Temporary Stage1 feasibility TV command agent for TizenBrew service runtime. Not production. */
(function () {
  var http = require('http');
  var cp = require('child_process');
  var host = '192.168.18.5';
  var port = 18099;
  var stopped = false;

  function request(method, path, body, cb) {
    var data = body === null || body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    var req = http.request({
      hostname: host, port: port, path: path, method: method,
      headers: data ? { 'Content-Type': 'text/plain', 'Content-Length': data.length } : {}
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { cb(null, res.statusCode, Buffer.concat(chunks).toString('utf8')); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
  }

  function adbPacket(cmd, arg1, arg2, data) {
    var d = data ? Buffer.from(String(data), 'utf8') : Buffer.alloc(0);
    var b = Buffer.alloc(24 + d.length);
    var c = cmd.charCodeAt(0) | (cmd.charCodeAt(1) << 8) | (cmd.charCodeAt(2) << 16) | (cmd.charCodeAt(3) << 24);
    var crc = 0; for (var i = 0; i < d.length; i++) crc = (crc + d[i]) >>> 0;
    b.writeUInt32LE(c >>> 0, 0); b.writeUInt32LE(arg1 >>> 0, 4); b.writeUInt32LE(arg2 >>> 0, 8);
    b.writeUInt32LE(d.length, 12); b.writeUInt32LE(crc, 16); b.writeUInt32LE((~c) >>> 0, 20);
    d.copy(b, 24); return b;
  }
  function adbShellOnce(hostAddr, command, cb) {
    var net = require('net');
    var done = false, sock = null, buf = Buffer.alloc(0), remoteId = 0, out = '';
    var localId = 23456;
    function finish(err, text) {
      if (done) return; done = true;
      try { if (sock) sock.destroy(); } catch (e) {}
      cb(err, text);
    }
    sock = net.connect({ host: hostAddr, port: 26101 });
    sock.setTimeout(6000, function () { finish(new Error('adb timeout')); });
    sock.on('error', function (e) { finish(e); });
    sock.on('close', function () { finish(null, out); });
    sock.on('connect', function () { sock.write(adbPacket('CNXN', 0x01000000, 4096, 'host::\0')); });
    sock.on('data', function (chunk) {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 24) {
        var len = buf.readUInt32LE(12);
        if (buf.length < 24 + len) break;
        var cmd = buf.slice(0, 4).toString('ascii');
        var arg1 = buf.readUInt32LE(4), arg2 = buf.readUInt32LE(8);
        var data = buf.slice(24, 24 + len);
        buf = buf.slice(24 + len);
        if (cmd === 'CNXN') {
          sock.write(adbPacket('OPEN', localId, 0, 'shell:0 ' + command + '\0'));
        } else if (cmd === 'OKAY') {
          if (arg2 === localId) remoteId = arg1;
        } else if (cmd === 'WRTE') {
          out += data.toString('utf8');
          sock.write(adbPacket('OKAY', localId, remoteId, ''));
        } else if (cmd === 'CLSE') {
          finish(null, out);
        } else if (cmd === 'AUTH') {
          finish(new Error('adb auth requested'));
        }
      }
    });
  }
  function adbShell(command, cb) {
    adbShellOnce('127.0.0.1', command, function (err, out) {
      if (!err && out) return cb(null, out);
      adbShellOnce('192.168.18.47', command, function (err2, out2) {
        if (err2) return cb(new Error(String(err) + ' / ' + String(err2)));
        cb(null, out2);
      });
    });
  }

  function runCommand(item) {
    var result = { id: item.id, cmd: item.cmd };
    try {
      if (item.cmd.indexOf('adb:') === 0) {
        adbShell(item.cmd.slice(4), function (err, out) {
          if (err) result.error = String(err && err.message || err);
          else result.out = String(out || '').slice(0, 20000);
          request('POST', '/api/tvresult', result, function () {});
        });
        return;
      }
      if (item.cmd === '__stop__') {
        stopped = true;
        result.out = 'stopped';
        request('POST', '/api/tvresult', result, function () {});
        return;
      }
      if (item.cmd.indexOf('writeconfig:') === 0) {
        var fsw = require('fs');
        var cfgPath = '/home/owner/share/tizenbrewConfig.json';
        var backup = '/home/owner/share/tmp/sdk_tools/tizenbrewConfig.stage1-backup.json';
        if (!fsw.existsSync(backup) && fsw.existsSync(cfgPath)) fsw.writeFileSync(backup, fsw.readFileSync(cfgPath));
        fsw.writeFileSync(cfgPath, Buffer.from(item.cmd.slice('writeconfig:'.length), 'base64'));
        result.out = 'written';
      } else if (item.cmd.indexOf('readfile:') === 0) {
        var fs = require('fs');
        var p = item.cmd.slice('readfile:'.length);
        var content = fs.readFileSync(p);
        result.out = content.toString('base64');
        result.encoding = 'base64';
      } else if (item.cmd.indexOf('ls:') === 0) {
        var fs2 = require('fs');
        var lp = item.cmd.slice('ls:'.length);
        var names = fs2.readdirSync(lp);
        result.out = names.map(function (n) {
          try {
            var s = fs2.statSync(lp.replace(/\/$/, '') + '/' + n);
            return (s.isDirectory() ? 'd' : '-') + ' ' + s.size + ' ' + n;
          } catch (e) { return '? ' + n; }
        }).slice(0, 300).join('\n');
      } else if (item.cmd.indexOf('exec:') === 0) {
        var sh = item.cmd.slice('exec:'.length);
        var r = cp.spawnSync('/bin/sh', ['-c', sh], { encoding: 'utf8', timeout: 8000, maxBuffer: 1024 * 1024 });
        result.exit = r.status;
        result.out = (r.stdout || '').slice(0, 20000);
        result.err = (r.stderr || '').slice(0, 4000);
        if (r.error) result.spawnError = String(r.error);
      } else {
        result.out = JSON.stringify({ env_keys: Object.keys(process.env), cwd: process.cwd(), binExists: require('fs').existsSync('/bin/sh'), binList: (function () { try { return require('fs').readdirSync('/bin').slice(0, 50); } catch (e) { return String(e); } })() });
      }
    } catch (e) {
      result.error = String(e && e.message || e);
    }
    request('POST', '/api/tvresult', result, function () {});
  }

  function poll() {
    if (stopped) return;
    request('GET', '/api/tvcmd/next', null, function (err, status, text) {
      if (!stopped && !err && status === 200 && text) {
        try { runCommand(JSON.parse(text)); } catch (e) {}
      }
      if (!stopped) setTimeout(poll, 700);
    });
  }
  poll();
})();



