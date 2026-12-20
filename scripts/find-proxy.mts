/* 27890 端到端明文测试:CONNECT 目标:80 → 隧道内 GET → 看是否有真实字节回来 */
import net from "node:net";
const CRLF = "\r\n";
async function tunnelGet(host: string, useProxy: boolean): Promise<string> {
  return Promise.race([
    new Promise<string>(r => {
      const s = net.connect({ host: useProxy ? "127.0.0.1" : host, port: useProxy ? 27890 : 80 });
      s.setTimeout(12000, () => { s.destroy(); r("12s 无响应"); });
      let buf = "";
      let tunneled = false;
      const fin = (v: string) => { s.destroy(); r(v); };
      s.on("error", e => fin("ERR " + (e as Error).message.slice(0, 40)));
      s.on("data", d => {
        buf += d.toString();
        if (!tunneled) {
          if (buf.startsWith("HTTP/1.1 2")) {
            tunneled = true; buf = "";
            s.write(`GET / HTTP/1.1${CRLF}Host: ${host}${CRLF}User-Agent: probe${CRLF}Connection: close${CRLF}${CRLF}`);
          } else if (buf.includes(CRLF)) { fin("CONNECT 拒绝: " + buf.split(CRLF)[0]); }
        } else if (buf.includes(CRLF + CRLF)) {
          fin("HTTP 状态行: " + buf.split(CRLF)[0] + " · " + buf.length + "B");
        }
      });
    }),
    new Promise<string>(r => setTimeout(() => r("watchdog 14s"), 14000)),
  ]);
}
console.log("经 27890 → rakuten:80  :", await tunnelGet("www.rakuten.co.jp", true));
console.log("经 27890 → yahoo:80    :", await tunnelGet("shopping.yahoo.co.jp", true));
process.exit(0);
