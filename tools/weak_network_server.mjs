// 仅供 verify_weak_network.py 使用。两条独立的本机 HTTP/2 连接，入口和数据不共用连接。
// 没有文件、外部 URL 或写入接口。启动参数和一次性证书从父进程管道读取，关管道即退出。
import { createSecureServer } from 'node:http2';
import { get } from 'node:http';
import { createInterface } from 'node:readline';
import { randomInt } from 'node:crypto';

const control = createInterface({ input: process.stdin, terminal: false });
control.on('close', () => process.exit(0));
control.once('line', async line => {
  const { tls, port } = JSON.parse(line);
  if (!Number.isInteger(port) || port < 20000 || port >= 60000) throw Error('invalid local port');
  const servers = [];
  for (const host of ['atlas.localhost', 'media.localhost']) {
    const server = createSecureServer(tls, (request, response) => {
      const path = request.url;
      if (request.method !== 'GET' || !request.authority?.startsWith(host + ':')
        || !/^\/(?!\/)/.test(path) || path.includes('..') || path.includes('\\')) {
        response.writeHead(404).end();
        return;
      }
      const upstream = get({ host: '127.0.0.1', port, path, agent: false }, source => {
        const headers = {};
        if (host === 'media.localhost') {
          const origin = 'https://atlas.localhost:' + servers[0];
          headers['access-control-allow-origin'] = origin;
          headers['timing-allow-origin'] = origin;
        }
        for (const k of ['content-encoding', 'content-type', 'content-length', 'cache-control']) {
          if (source.headers[k]) headers[k] = source.headers[k];
        }
        if (response.destroyed) return source.resume();
        response.writeHead(source.statusCode, headers);
        source.pipe(response);
      });
      upstream.on('error', () => { if (!response.destroyed && !response.headersSent) response.writeHead(502).end(); });
      response.on('close', () => upstream.destroy());
    });
    for (let tries = 0; ; tries++) {
      try {
        await new Promise((resolve, reject) => {
          const error = err => { server.off('listening', ok); reject(err); };
          const ok = () => { server.off('error', error); resolve(); };
          server.once('error', error).once('listening', ok).listen(randomInt(20000, 60000), '127.0.0.1');
        });
        break;
      } catch (error) {
        if (tries >= 19 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
      }
    }
    servers.push(server.address().port);
  }
  console.log(JSON.stringify(servers));
});
