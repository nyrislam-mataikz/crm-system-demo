import { describe, expect, it } from "vitest";
import { fromServer, toServer, withSipHostFix } from "@/lib/calls/sip-host-fix";

// так Asterisk на сервере с именем «12345» звонит в браузер (из журнала, номера заменены)
const INVITE = [
  "INVITE sip:web-201@127.0.0.1:56968;transport=ws SIP/2.0",
  "Via: SIP/2.0/WS 127.0.0.1:8088;rport;branch=z9hG4bKPj9b52;alias",
  'From: "77001234567" <sip:77001234567@sipuni.example>;tag=7256',
  "To: <sip:web-201@127.0.0.1>",
  "Contact: <sip:asterisk@12345:5060;transport=ws>",
  "Call-ID: bd891561-37b2@12345",
  "CSeq: 17199 INVITE",
  "Content-Type: application/sdp",
  "Content-Length: 40",
  "",
  "v=0\r\no=- 1 1 IN IP4 203.0.113.20\r\ns=12345",
].join("\r\n");

describe("SIP: имя сервера из цифр", () => {
  it("для браузера Contact получает допустимое имя", () => {
    const m = fromServer(INVITE);
    expect(m).toContain("Contact: <sip:asterisk@12345.pbx.invalid:5060;transport=ws>");
  });
  it("номера, IP-адреса, Call-ID и голос (SDP) не меняются", () => {
    const m = fromServer(INVITE);
    expect(m).toContain("sip:77001234567@sipuni.example");
    expect(m).toContain("sip:web-201@127.0.0.1:56968");
    expect(m).toContain("Via: SIP/2.0/WS 127.0.0.1:8088");
    expect(m).toContain("Call-ID: bd891561-37b2@12345\r\n");
    expect(m.endsWith("s=12345")).toBe(true);
  });
  it("From проверки связи и Via с именем сервера", () => {
    expect(fromServer("OPTIONS sip:web-201@1.2.3.4 SIP/2.0\r\nFrom: <sip:web-201@7d11d4cef551>;tag=1\r\nVia: SIP/2.0/WS 12345:8088;branch=z\r\n\r\n")).toBe(
      "OPTIONS sip:web-201@1.2.3.4 SIP/2.0\r\nFrom: <sip:web-201@7d11d4cef551.pbx.invalid>;tag=1\r\nVia: SIP/2.0/WS 12345.pbx.invalid:8088;branch=z\r\n\r\n",
    );
  });
  it("обычные имена не трогаются", () => {
    const ok = "SIP/2.0 200 OK\r\nContact: <sip:asterisk@demo-crm.example:5060>\r\nFrom: <sip:web-201@pbx>;tag=1\r\n\r\n";
    expect(fromServer(ok)).toBe(ok);
  });
  it("на сервер уходит как было — туда и обратно без изменений", () => {
    expect(toServer(fromServer(INVITE))).toBe(INVITE);
    // свой адрес браузера (*.invalid) не трогаем
    const mine = "REGISTER sip:x SIP/2.0\r\nContact: <sip:web-201@4k2j9x0a.invalid;transport=ws>\r\n\r\n";
    expect(toServer(mine)).toBe(mine);
  });
  it("обёртка сокета: входящие исправляются, исходящие возвращаются", () => {
    const sent: string[] = [];
    const inner = {
      via_transport: "WSS",
      url: "wss://x",
      sip_uri: "sip:x;transport=ws",
      connect() {},
      disconnect() {},
      send: (m: string) => (sent.push(m), true),
      isConnected: () => true,
      isConnecting: () => false,
      onconnect: null,
      ondisconnect: null,
      ondata: null as ((d: string | ArrayBuffer) => void) | null,
    };
    const s = withSipHostFix(inner);
    const got: (string | ArrayBuffer)[] = [];
    s.ondata = (d) => got.push(d);
    inner.ondata!(INVITE);
    expect(String(got[0])).toContain("@12345.pbx.invalid:5060");
    s.send(String(got[0]));
    expect(sent[0]).toBe(INVITE);
    expect(s.url).toBe("wss://x");
  });
});
