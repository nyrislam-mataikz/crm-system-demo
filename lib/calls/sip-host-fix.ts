// Входящие звонки не доходили до звонилки: в SIP-сообщениях к браузеру Asterisk пишет в адресах имя сервера
// (Contact: <sip:asterisk@12345:5060>, From в проверке связи). Имя сервера у хостинга — одни цифры, а такое имя
// по правилам SIP недопустимо: JsSIP не разбирает сообщение и молча его выбрасывает — звонок не звонит, ответить нечем.
// Исходящие не страдали: в ответах Asterisk таких адресов нет.
// Здесь имя, начинающееся с цифры, для браузера превращается в допустимое («12345.pbx.invalid»), а в сообщениях
// обратно на сервер возвращается как было — для Asterisk ничего не меняется. Голос (SDP) не трогаем.

const SUFFIX = ".pbx.invalid";

// хост после «sip:» / «sip:user@» или в Via («SIP/2.0/WS host:port»): одно слово, начинается с цифры (IP-адрес с точками — не он)
const URI_HOST = /(\bsips?:(?:[^@\s;>"]+@)?)(\d[A-Za-z0-9-]*)(?=[:;>?\s]|$)/g;
const VIA_HOST = /(\bSIP\/2\.0\/[A-Za-z]+[ \t]+)(\d[A-Za-z0-9-]*)(?=[:;\s]|$)/g;
const FIXED_HOST = new RegExp(`(\\d[A-Za-z0-9-]*)${SUFFIX.replace(/\./g, "\\.")}`, "g");

function mapHeaders(message: string, fn: (headers: string) => string): string {
  const end = message.indexOf("\r\n\r\n");
  return end < 0 ? fn(message) : fn(message.slice(0, end)) + message.slice(end);
}

/** Сообщение от сервера — для JsSIP. */
export function fromServer(message: string): string {
  return mapHeaders(message, (h) => h.replace(URI_HOST, `$1$2${SUFFIX}`).replace(VIA_HOST, `$1$2${SUFFIX}`));
}

/** Сообщение от JsSIP — на сервер: подменённые имена возвращаются как были. */
export function toServer(message: string): string {
  return mapHeaders(message, (h) => h.replace(FIXED_HOST, "$1"));
}

/** Интерфейс сокета JsSIP (то, что ему нужно от WebSocketInterface). */
type SipSocket = {
  via_transport: string;
  readonly url: string;
  readonly sip_uri: string;
  connect(): void;
  disconnect(): void;
  send(message: string | ArrayBuffer): boolean;
  isConnected(): boolean;
  isConnecting(): boolean;
  onconnect: (() => void) | null;
  ondisconnect: ((error: boolean, code?: number, reason?: string) => void) | null;
  ondata: ((data: string | ArrayBuffer) => void) | null;
};

/** Обёртка над сокетом JsSIP: исправляет имена в обе стороны, остальное — как у исходного сокета. */
export function withSipHostFix<T extends SipSocket>(inner: T): SipSocket {
  return {
    get via_transport() {
      return inner.via_transport;
    },
    set via_transport(v: string) {
      inner.via_transport = v;
    },
    get url() {
      return inner.url;
    },
    get sip_uri() {
      return inner.sip_uri;
    },
    connect: () => inner.connect(),
    disconnect: () => inner.disconnect(),
    send: (message) => inner.send(typeof message === "string" ? toServer(message) : message),
    isConnected: () => inner.isConnected(),
    isConnecting: () => inner.isConnecting(),
    get onconnect() {
      return inner.onconnect;
    },
    set onconnect(fn) {
      inner.onconnect = fn;
    },
    get ondisconnect() {
      return inner.ondisconnect;
    },
    set ondisconnect(fn) {
      inner.ondisconnect = fn;
    },
    get ondata() {
      return inner.ondata;
    },
    set ondata(fn) {
      inner.ondata = fn ? (data) => fn(typeof data === "string" ? fromServer(data) : data) : null;
    },
  };
}
