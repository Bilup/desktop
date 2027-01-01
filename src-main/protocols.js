const path = require('path');
const os = require('os');
const nodeURL = require('url');
const {app, protocol, net} = require('electron');
const {getDist, getPlatform} = require('./platform');
const settings = require('./settings');
// 全仓库唯一的 Brotli 编解码入口（见 src-main/brotli.js）
const {decompress: brotliDecompress, compress: brotliCompress, MAX_INPUT_BYTES} = require('./brotli');
const packageJSON = require('../package.json');

/**
 * @typedef Metadata
 * @property {string} root
 * @property {boolean} [standard] Defaults to false
 * @property {boolean} [supportFetch] Defaults to false
 * @property {boolean} [secure] Defaults to false
 * @property {boolean} [brotli] Defaults to false
 * @property {boolean} [embeddable] Defaults to false
 * @property {boolean} [stream] Defaults to false
 * @property {string} [directoryIndex] Defaults to none
 * @property {string} [defaultExtension] Defaults to n one
 * @property {string} [csp] Defaults to none
 */

/** @type {Record<string, Metadata>} */
const FILE_SCHEMES = {
  'tw-editor': {
    root: path.resolve(__dirname, '../dist-renderer-webpack/editor'),
    standard: true,
    supportFetch: true,
    secure: true,
    embeddable: true, // migration helper
  },
  'tw-privacy': {
    root: path.resolve(__dirname, '../src-renderer/privacy'),
    embeddable: true,
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
  },
  'tw-about': {
    root: path.resolve(__dirname, '../src-renderer/about'),
    embeddable: true,
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
  },
  'tw-packager': {
    root: path.resolve(__dirname, '../src-renderer/packager'),
    standard: true,
    secure: true,
    embeddable: true, // migration helper
  },
  'tw-library': {
    root: path.resolve(__dirname, '../dist-library-files'),
    supportFetch: true,
    brotli: true,
    csp: "default-src 'none';"
  },
  'tw-extensions': {
    root: path.resolve(__dirname, '../dist-extensions'),
    supportFetch: true,
    brotli: true,
    embeddable: true,
    stream: true,
    directoryIndex: 'index.html',
    defaultExtension: '.html',
    csp: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
    // 云端优先、失败回退本地的逻辑（remoteFallback）
    remoteFallback: 'https://extensions.turbowarp.org'
  },
  'bl-extensions': {
    root: path.resolve(__dirname, '../dist-bilup-extensions'),
    supportFetch: true,
    brotli: true,
    embeddable: true,
    stream: true,
    directoryIndex: 'index.html',
    defaultExtension: '.html',
    csp: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
    remoteFallback: 'https://extensions.bilup.org'
  },
  'ae-extensions': {
    root: path.resolve(__dirname, '../dist-astra-extensions'),
    supportFetch: true,
    brotli: true,
    embeddable: true,
    stream: true,
    directoryIndex: 'index.html',
    defaultExtension: '.html',
    csp: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
    // 注意：Astra 云端 URL 带 /extensions 前缀，本地缓存路径不含此前缀
    remoteFallback: 'https://editors.astras.top/extensions'
  },
  'mw-extensions': {
    root: path.resolve(__dirname, '../dist-mw-extensions'),
    supportFetch: true,
    brotli: true,
    embeddable: true,
    stream: true,
    directoryIndex: 'index.html',
    defaultExtension: '.html',
    csp: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
    remoteFallback: 'https://extensions.mistium.com'
  },
  'sp-extensions': {
    root: path.resolve(__dirname, '../dist-sp-extensions'),
    supportFetch: true,
    brotli: true,
    embeddable: true,
    stream: true,
    directoryIndex: 'index.html',
    defaultExtension: '.html',
    csp: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
    // When the file isn't available in the local cache, fall back to the
    // original remote source. If the remote source also fails, the bundled
    // cache (and any previously downloaded files) is used instead.
    remoteFallback: 'https://sharkpools-extensions.vercel.app'
  },
  'tw-update': {
    root: path.resolve(__dirname, '../src-renderer/update'),
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src https://desktop.bilup.org"
  },
  'tw-security-prompt': {
    root: path.resolve(__dirname, '../src-renderer/security-prompt'),
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';"
  },
  'tw-file-access': {
    root: path.resolve(__dirname, '../src-renderer/file-access'),
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
  }
};

/**
 * 在模块加载时就把 scheme 名字写回 metadata。
 *
 * 注册循环里也会写一次，但那要等到 app ready；预热、运行时缓存目录这些地方如果
 * 依赖"注册已经跑过"，就会变成一个只在特定启动时序下才成立的隐式假设。
 */
for (const [scheme, metadata] of Object.entries(FILE_SCHEMES)) {
  metadata.scheme = scheme;
}

const MIME_TYPES = new Map();MIME_TYPES.set('.html', 'text/html');
MIME_TYPES.set('.js', 'text/javascript');
MIME_TYPES.set('.map', 'application/json');
MIME_TYPES.set('.txt', 'text/plain');
MIME_TYPES.set('.json', 'application/json');
MIME_TYPES.set('.wav', 'audio/wav');
MIME_TYPES.set('.svg', 'image/svg+xml');
MIME_TYPES.set('.png', 'image/png');
MIME_TYPES.set('.jpg', 'image/jpeg');
MIME_TYPES.set('.gif', 'image/gif');
MIME_TYPES.set('.cur', 'image/x-icon');
MIME_TYPES.set('.ico', 'image/x-icon');
MIME_TYPES.set('.mp3', 'audio/mpeg');
MIME_TYPES.set('.mp4', 'video/mp4');
MIME_TYPES.set('.wav', 'audio/wav');
MIME_TYPES.set('.ogg', 'audio/ogg');
MIME_TYPES.set('.ttf', 'font/ttf');
MIME_TYPES.set('.otf', 'font/otf');
MIME_TYPES.set('.woff', 'font/woff');
MIME_TYPES.set('.woff2', 'font/woff2');
MIME_TYPES.set('.hex', 'application/octet-stream');
MIME_TYPES.set('.zip', 'application/zip');
MIME_TYPES.set('.xml', 'text/xml');
MIME_TYPES.set('.md', 'text/markdown');

/**
 * 按文件魔数修正 content-type。
 *
 * 背景：素材库的文件名必须保持原样——scratch-storage 用
 * `assets.scratch.mit.edu/<md5>.<ext>` 拼 URL，扩展名来自项目文件本身，
 * 改了就 404。而 scripts/optimize-library-assets.mjs 会在构建期把
 * png 转成 WebP、wav 转成 Opus/FLAC 以减小包体，于是会出现
 * "文件名是 .png、内容其实是 WebP" 这种情况。
 *
 * 浏览器对 image/* 和 decodeAudioData 都能 sniff 实际格式，理论上不改也能用；
 * 但显式给出正确的 content-type 不依赖这种宽容行为，也便于排查。
 *
 * 只认几个明确的魔数，其余一律返回扩展名推断的结果。
 *
 * @param {Buffer|Uint8Array|null|undefined} data
 * @param {string} fallback 按扩展名得到的 content-type
 * @returns {string}
 */
const sniffContentType = (data, fallback) => {
  if (!data || data.length < 12) {
    return fallback;
  }
  // WebP: "RIFF" + 4 字节长度 + "WEBP"
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
      data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
    return 'image/webp';
  }
  // Ogg（Opus / Vorbis）: "OggS"
  if (data[0] === 0x4f && data[1] === 0x67 && data[2] === 0x67 && data[3] === 0x53) {
    return 'audio/ogg';
  }
  // FLAC: "fLaC"
  if (data[0] === 0x66 && data[1] === 0x4c && data[2] === 0x61 && data[3] === 0x43) {
    return 'audio/flac';
  }
  // PNG: 89 50 4E 47
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return 'image/png';
  }
  return fallback;
};

protocol.registerSchemesAsPrivileged(Object.entries(FILE_SCHEMES).map(([scheme, metadata]) => ({
  scheme,
  privileges: {
    standard: !!metadata.standard,
    supportFetchAPI: true,
    secure: !!metadata.secure,
    stream: !!metadata.stream,
    corsEnabled: true,
    bypassCSP: true,
    // V8 code cache：这是桌面端"冷启动比网页端慢"最直接的开关。
    //
    // 网页端的 JS 由 HTTP 提供，Chromium 会把 V8 编译结果落到磁盘
    // （generated code cache，键为 resource_url + origin_lock），下次启动直接
    // 反序列化，省掉解析+编译；官方数据是解析编译时间降 20%~40%。编辑器产物
    // 是几 MB 的 index.js，这一项就是几百毫秒级别。
    //
    // 自定义协议默认拿不到这一层，必须在这里显式打开。注意：
    //   - **必须与 standard 联动**。Electron 在注册时如果发现
    //     `codeCache && !standard` 会直接抛
    //     "Code cache can only be enabled when the custom scheme is registered
    //     as standard scheme."，整个主进程起不来（不是静默忽略！）。
    //     所以这里只能跟随 metadata.standard，不能无条件写 true。
    //     目前只有 tw-editor / tw-packager 声明了 standard: true，其余（含五个
    //     扩展库协议）都不是，因此拿不到 code cache —— 想让它们也吃到，前提是把
    //     scheme 改成 standard，而那会改变 URL 解析语义（相对路径 / host 解析），
    //     有把扩展加载搞坏的风险，要单独验证后再动。
    //   - 这条路径**不经过 Chromium 的 HTTP 缓存**（generated code cache 与
    //     HttpCache 是两套东西），所以给响应加 cache-control / ETag / 304 在这
    //     里是死代码，别为此改协议实现。
    //   - 陈旧风险由 V8 自己兜：code cache 头部带 sourceHash，源码变了会被
    //     直接拒绝并重新编译，不需要按内容给文件改名。
    // https://www.electronjs.org/docs/latest/api/structures/custom-scheme
    codeCache: !!metadata.standard
  }
})));


/**
 * Directory where files downloaded from the remote fallback are cached so
 * they keep working when the app is offline or the remote is unreachable.
 *
 * 每个扩展库协议（tw/mw/ae/bl/sp）都必须有各自独立的运行时缓存目录，
 * 否则不同扩展库的同名扩展（相对路径相同）会互相覆盖/污染：例如先访问
 * TurboWarp 的 custom.js 会把内容写入共享目录，之后加载 MistWarp 的同名
 * custom.js 时会优先命中这份被污染的缓存，导致把 A 库的扩展加载成 B 库的。
 * @param {string} scheme 使用该缓存目录的协议 scheme 名（如 'tw-extensions'）
 */
const getRuntimeCacheRoot = (scheme) => path.join(app.getPath('userData'), scheme);

/**
 * 进程内缓存：key = `${scheme}:${relativePath}`，value = 文件内容 Buffer
 * （brotli 方案存已解压内容，普通方案存原始字节）。
 *
 * 为什么必须有这一层：一个 Scratch 项目里同一个素材（costume/sound 的
 * md5ext）会被多个角色、多次加载引用，扩展库的同一个 js/json 也会被反复
 * 拉取。改造前每一次请求都要走一遍 readFile（+ brotliDecompress），而且全部
 * 发生在 Electron 主进程上 —— 主进程被这些同步化的解压任务占住时，窗口
 * 消息、IPC、协议响应都会一起变慢，表现就是 "桌面端比网页端卡"。
 * 网页端有浏览器 HTTP 缓存兜住同一件事，桌面端必须自己兜。
 *
 * 编辑器本体的 tw-editor 协议同样走这里：index.js 是几 MB 的文件，每次开窗
 * （Ctrl+N）和刷新都会重新从 asar 读一遍，缓存后这些读取直接消失。
 *
 * 用 Map 的插入顺序实现 LRU：命中后删掉再 set 回去，最老的键在遍历时最先
 * 出现。总容量有上限，避免大项目把主进程内存吃满。
 *
 * 预算跟着物理内存走，而不是写死一个数：主进程多留一点只是省几次磁盘读，
 * 渲染进程少一点却可能被内存压力直接压死 —— 那正是「编辑器随时崩溃」
 * （render-process-gone，reason=oom）最常见的成因。8GB 机器上约 80MB，
 * 16GB 及以上封顶 128MB，内存更小的机器按比例继续收窄。
 */
const MEMORY_CACHE_MAX_BYTES = Math.min(
  128 * 1024 * 1024,
  Math.max(24 * 1024 * 1024, Math.floor(os.totalmem() * 0.01))
);
/**
 * 单个文件超过这个大小就不进内存缓存（避免一个超大素材把缓存挤空）。
 * 生产构建的 index.js（含 scratch-vm/render/blocks 的编辑器整包）正常在 10MB
 * 上下，所以单条上限必须留够，否则会丢掉冷启动的 code cache 之外那层收益。
 */
const MEMORY_CACHE_MAX_ENTRY_BYTES = Math.min(
  32 * 1024 * 1024,
  MEMORY_CACHE_MAX_BYTES
);
/** @type {Map<string, Buffer>} */
const memoryCache = new Map();
let memoryCacheBytes = 0;

const memoryCacheKey = (scheme, relativePath) => `${scheme}:${relativePath}`;

/**
 * @param {string} key
 * @returns {Buffer|null}
 */
const memoryCacheGet = (key) => {
  const data = memoryCache.get(key);
  if (!data) {
    return null;
  }
  // 重新插入以刷新 LRU 顺序
  memoryCache.delete(key);
  memoryCache.set(key, data);
  return data;
};

/**
 * @param {string} key
 * @param {Buffer} data
 */
const memoryCacheSet = (key, data) => {
  if (!Buffer.isBuffer(data) || data.length > MEMORY_CACHE_MAX_ENTRY_BYTES) {
    return;
  }

  const existing = memoryCache.get(key);
  if (existing) {
    memoryCacheBytes -= existing.length;
    memoryCache.delete(key);
  }

  memoryCache.set(key, data);
  memoryCacheBytes += data.length;

  while (memoryCacheBytes > MEMORY_CACHE_MAX_BYTES && memoryCache.size > 1) {
    const oldestKey = memoryCache.keys().next().value;
    const oldest = memoryCache.get(oldestKey);
    memoryCache.delete(oldestKey);
    memoryCacheBytes -= oldest.length;
  }
};

/**
 * Whether the remote source may be contacted right now: the scheme has a
 * remote base URL, the network is online, and we are not inside the short
 * cooldown that follows a failed attempt (so an unreachable server doesn't
 * make every request wait out a timeout).
 *
 * 这里故意不看 settings.cloudExtensions：那个开关决定的是"这次加载要不要在
 * 关键路径上等云端"，而不是"允不允许访问云端"。关闭时仍然会在后台悄悄查更新
 * （见 resolveBrotliData）。
 *
 * 冷却按 scheme 各记一份。以前是一个全局时间戳：任何一个库（vercel.app 上的
 * SharkPools 最容易）超时之后，60 秒内**所有**扩展库都不再回源 —— 包括"本地
 * 缓存里压根没有这个文件、只能靠云端"的情况，那会直接抛 400，表现为点开某个
 * 扩展就报加载失败，而同一时刻网络其实是通的。
 * @type {Map<string, number>}
 */
const remoteFallbackCooldownUntil = new Map();
const canAttemptRemoteFallback = (metadata) => (
  metadata.remoteFallback &&
  net.isOnline() &&
  Date.now() >= (remoteFallbackCooldownUntil.get(metadata.scheme) || 0)
);

/**
 * Builds the remote URL that matches how prepare-sp-extensions.mjs stores files:
 * every path segment is URL-encoded and joined with "/".
 * @param {string} baseURL
 * @param {string} relativePath
 * @returns {string|null}
 */
const toRemoteFallbackURL = (baseURL, relativePath) => {
  const normalized = String(relativePath).replace(/^\/+/, '').replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some(i => i === '..')) {
    return null;
  }
  const encodedPath = parts.map(i => encodeURIComponent(i)).join('/');
  return `${baseURL}/${encodedPath}`;
};

/**
 * 云端回退请求的超时时间（毫秒）。
 *
 * 这个值必须明显小于渲染进程侧各自的 fetch 超时（扩展画廊 fetchLibrary
 * 使用 10s AbortController）。否则云端挂起时（连接被黑洞、代理超时、DNS
 * 卡住等），协议层要等满 10s 才放弃云端并回退本地缓存，而渲染进程在
 * 10s 时已先一步 abort 请求——本地缓存响应到达时已被丢弃，表现为
 * "云端加载失败但本地缓存没有加载"。
 */
const REMOTE_FETCH_TIMEOUT_MS = 5000;

/**
 * 云端回退响应体的上限（未压缩大小）。
 *
 * 回退源是外部服务器；即使正常文件很小，也不能假设它一定返回合理大小。
 * 用与 Brotli 输入相同的 64MB 上限，超过即视为异常响应并回退本地缓存，
 * 避免 `chunks` + `Buffer.concat` 把主进程内存按响应大小无上限放大。
 */
const REMOTE_RESPONSE_MAX_BYTES = MAX_INPUT_BYTES;

/**
 * Fetch a single file from the remote fallback with a timeout.
 *
 * This promise is guaranteed to settle (with Buffer or null) no matter what
 * happens: network error, non-200 status, timeout, or the server accepting
 * the connection but never finishing the response body. Without this, a
 * hanging remote (eg. SharkPools) would leave the protocol handler stuck
 * forever instead of falling back to the local cache.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<Buffer|null>}
 */
const fetchRemoteWithTimeout = (url, timeoutMs = REMOTE_FETCH_TIMEOUT_MS) => new Promise((resolve) => {
  let parsedURL;
  try {
    parsedURL = new URL(url);
  } catch (e) {
    resolve(null);
    return;
  }

  let settled = false;
  let timer = null;
  const finish = (result) => {
    if (settled) {
      return;
    }
    settled = true;
    if (timer) {
      clearTimeout(timer);
    }
    resolve(result);
  };

  const mod = parsedURL.protocol === 'http:' ? require('http') : require('https');
  const request = mod.get(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; Bilup/1.0)',
      'accept-encoding': 'identity'
    }
  });
  timer = setTimeout(() => {
    // 超时：销毁连接并立即结束等待，由调用方回退到本地缓存
    request.destroy();
    finish(null);
  }, timeoutMs);
  request.on('response', (response) => {
    if (response.statusCode !== 200) {
      response.resume();
      finish(null);
      return;
    }
    const chunks = [];
    let receivedBytes = 0;
    response.on('data', (chunk) => {
      if (settled) {
        return;
      }
      receivedBytes += chunk.length;
      if (receivedBytes > REMOTE_RESPONSE_MAX_BYTES) {
        // 超限：丢弃已收内容并终止连接，由调用方回退本地缓存。
        chunks.length = 0;
        request.destroy();
        console.warn(`[extensions] Remote response too large: ${url}`);
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => finish(Buffer.concat(chunks)));
    // 服务器在响应体传完之前断开连接：同样结束等待，回退本地缓存
    response.on('error', () => finish(null));
    response.on('aborted', () => finish(null));
    response.on('close', () => finish(null));
  });
  request.on('error', () => finish(null));
});

/**
 * Saves a remote fallback response into the writable runtime cache.
 * @param {string} scheme The scheme this file belongs to (for cache isolation).
 * @param {string} relativePath
 * @param {Buffer} data
 */
const writeRuntimeCache = async (scheme, relativePath, data) => {
  const runtimePath = path.join(getRuntimeCacheRoot(scheme), `${relativePath}.br`);
  const fsPromises = require('fs/promises');
  await fsPromises.mkdir(path.dirname(runtimePath), {recursive: true});
  const compressed = await brotliCompress(data);
  await fsPromises.writeFile(runtimePath, compressed);
};

/**
 * Reads a file from the local caches: the writable runtime cache first, then
 * the bundled (read-only) cache.
 * @param {Metadata} metadata
 * @param {string} relativePath
 * @returns {Promise<Buffer|null>}
 */
const tryReadLocal = async (metadata, relativePath) => {
  const fsPromises = require('fs/promises');

  const candidates = [];
  // The writable runtime cache only exists for schemes that use a remote fallback.
  if (metadata.remoteFallback) {
    candidates.push(path.join(getRuntimeCacheRoot(metadata.scheme), `${relativePath}.br`));
  }
  candidates.push(path.join(metadata.root, `${relativePath}.br`));

  for (const candidate of candidates) {
    try {
      const brotliData = await fsPromises.readFile(candidate);
      return await brotliDecompress(brotliData);
    } catch (e) {
      // Try the next cache location.
    }
  }

  return null;
};

/**
 * Tries the remote fallback. On failure records a cooldown so subsequent
 * requests skip the remote until the cooldown expires.
 *
 * When the remote responds with content that differs from the local caches,
 * it is written into the writable runtime cache, effectively "overwriting"
 * the bundled cache with the latest remote version (the bundled cache ships
 * inside a read-only asar, so the runtime cache is the override layer that
 * tryReadLocal() checks first).
 * @param {Metadata} metadata
 * @param {string} relativePath
 * @param {Buffer|null} [localData] 已经读到的本地内容。传入后可以省掉一次
 *  readFile + brotliDecompress 的比对读（调用方通常刚拿过这份数据）。
 * @returns {Promise<Buffer|null>}
 */
const tryFetchRemote = async (metadata, relativePath, localData = null) => {
  if (!canAttemptRemoteFallback(metadata)) {
    return null;
  }
  const url = toRemoteFallbackURL(metadata.remoteFallback, relativePath);
  if (!url) {
    return null;
  }
  const data = await fetchRemoteWithTimeout(url);
  if (!data) {
    // Remote unreachable: fall back to the local cache for a while.
    // 只冷却这个 scheme，别让一个库拖累其它库。
    remoteFallbackCooldownUntil.set(metadata.scheme, Date.now() + 60 * 1000);
    console.warn(`[extensions] Failed to fetch ${url}, using local cache`);
    return null;
  }
  remoteFallbackCooldownUntil.delete(metadata.scheme);

  // 云端读取成功：若内容与本地缓存不一致，则用云端版本覆盖本地
  // （写入运行时缓存，读取时优先于打包缓存），保证离线时也是最新版本。
  // 内容一致时跳过写入，避免无谓的磁盘 IO。写入失败不阻断响应。
  try {
    const baseline = localData || await tryReadLocal(metadata, relativePath);
    if (!baseline || !baseline.equals(data)) {
      await writeRuntimeCache(metadata.scheme, relativePath, data);
      console.log(`[extensions] Updated local cache for ${relativePath}`);
    }
  } catch (error) {
    console.warn(`[extensions] Failed to update local cache for ${relativePath}:`, error.message);
  }
  return data;
};

/**
 * 云端优先模式下，同一个文件的并发请求共用一次云端拉取。
 *
 * 内存缓存此时只作为"已解压内容 / 本地兜底"使用、不参与"要不要问云端"的决策，
 * 所以像扩展脚本被 <link rel=preload> 和 <script> 各请求一次这种并发
 * 必须在"拉取中"这一层合并，否则会重复走网络（最坏还要等两次超时）。
 * @type {Map<string, Promise<Buffer|null>>}
 */
const inflightRemoteFetches = new Map();
const fetchRemoteShared = (metadata, relativePath, key) => {
  const existing = inflightRemoteFetches.get(key);
  if (existing) {
    return existing;
  }
  const pending = tryFetchRemote(metadata, relativePath).finally(() => {
    inflightRemoteFetches.delete(key);
  });
  inflightRemoteFetches.set(key, pending);
  return pending;
};

/**
 * 正在进行中的后台云端刷新，按 `scheme:relativePath` 去重，避免同一个文件
 * 在一批并发请求里被重复拉取。
 * @type {Set<string>}
 */
const inflightRemoteRefreshes = new Set();

/**
 * Stale-while-revalidate：本地缓存已经命中时，立刻把内容交给渲染进程，同时
 * 在后台悄悄问一次云端有没有新版本。
 *
 * 只有在用户关闭「从云端加载扩展」（settings.cloudExtensions === false）时
 * 才走这里：本次加载不等网络，但云端仍然会在有条件（联网且不在冷却期）时
 * 更新本地缓存，下次加载生效。开启该设置时由 resolveBrotliData 在关键路径上
 * 直接向云端拉取，不会走这条后台路径。
 * @param {Metadata} metadata
 * @param {string} relativePath
 * @param {string} key 进程内缓存 key
 * @param {Buffer} localData 当前本地内容
 */
const refreshFromRemoteInBackground = (metadata, relativePath, key, localData) => {
  if (!canAttemptRemoteFallback(metadata) || inflightRemoteRefreshes.has(key)) {
    return;
  }

  inflightRemoteRefreshes.add(key);
  tryFetchRemote(metadata, relativePath, localData)
    .then((data) => {
      // 云端有更新：同步刷新进程内缓存，下一次请求立刻用上新版本。
      if (data) {
        memoryCacheSet(key, data);
      }
    })
    .catch((error) => {
      console.warn(`[extensions] Background refresh failed for ${relativePath}:`, error.message);
    })
    .finally(() => {
      inflightRemoteRefreshes.delete(key);
    });
};

/**
 * Resolves a file for a brotli-cached scheme.
 *
 * 两条路径由 settings.cloudExtensions（设置里的「从云端加载扩展」）决定：
 * - 开启：关键路径先向云端拉取（最多等 5 秒 REMOTE_FETCH_TIMEOUT_MS）。
 *   拉到后与本地副本比对，内容有变化就写入运行时缓存覆盖本地（读取时优先
 *   于打包缓存），并返回云端内容；拉不到（断网、超时、出错或处于 60 秒
 *   冷却期）则退回本地兜底：本地有副本就用，没有才报错。
 * - 关闭：进程内缓存 -> 本地缓存（运行时缓存优先，其次打包缓存）立即返回；
 *   随后在后台有条件（联网且不在冷却期）时悄悄查云端，有更新写回本地，
 *   下次加载生效，本次请求不等它。
 *
 * 注意开启时内存缓存不参与"要不要问云端"的决策 —— 它只存已解压内容、以及
 * 作为云端拉取失败时的本地兜底；同一文件的并发请求由 fetchRemoteShared 合并。
 * @param {Metadata} metadata
 * @param {string} relativePath
 * @returns {Promise<Buffer>}
 */
const resolveBrotliData = async (metadata, relativePath) => {
  const key = memoryCacheKey(metadata.scheme, relativePath);

  if (settings.cloudExtensions) {
    // 云端优先：拉取 + 与本地比对/覆盖都在 tryFetchRemote 里完成。
    const remoteData = await fetchRemoteShared(metadata, relativePath, key);
    if (remoteData) {
      memoryCacheSet(key, remoteData);
      return remoteData;
    }

    // 云端拉不到：本地兜底（失败冷却已在 tryFetchRemote 里按 scheme 记下）。
    const fallback = memoryCacheGet(key) || await tryReadLocal(metadata, relativePath);
    if (fallback) {
      memoryCacheSet(key, fallback);
      return fallback;
    }

    throw new Error(`Failed to read file: ${relativePath}`);
  }

  // 关闭云端加载：本地优先，命中后后台悄悄查更新。
  const localData = memoryCacheGet(key) || await tryReadLocal(metadata, relativePath);
  if (localData) {
    memoryCacheSet(key, localData);
    refreshFromRemoteInBackground(metadata, relativePath, key, localData);
    return localData;
  }

  throw new Error(`Failed to read file: ${relativePath}`);
};

/**
 * 读取普通（非 brotli）方案的静态文件，走同一套进程内 LRU。
 *
 * 典型对象是 tw-editor 的编辑器产物：index.js 有几 MB，还有 blocks-media 的
 * 图标、字体等。这些文件之前每次请求都在主进程重新 readFile —— 从 asar 里
 * 读几 MB 要走一次解包，窗口刚开、正在解析 JS 的时候尤其明显。缓存之后只有
 * 首次读盘。
 * @param {Metadata} metadata
 * @param {string} relativePath 相对 metadata.root 的路径（缓存键的一部分）
 * @param {string} absolutePath 已经解析并做过越权校验的绝对路径
 * @returns {Promise<Buffer>}
 */
const resolvePlainFileData = async (metadata, relativePath, absolutePath) => {
  const key = memoryCacheKey(metadata.scheme, relativePath);

  const cached = memoryCacheGet(key);
  if (cached) {
    return cached;
  }

  const data = await require('fs/promises').readFile(absolutePath);
  memoryCacheSet(key, data);
  return data;
};

/**
 * @param {unknown} xml
 * @returns {string}
 */
const escapeXML = (xml) => String(xml).replace(/[<>&'"]/g, c => {
  switch (c) {
    case '<': return '&lt;';
    case '>': return '&gt;';
    case '&': return '&amp;';
    case '\'': return '&apos;';
    case '"': return '&quot;';
  }
});

/**
 * Note that custom extensions will be able to access this page and all of the information in it.
 * @param {Request | Electron.ProtocolRequest} request
 * @param {unknown} errorMessage
 * @returns {string}
 */
const createErrorPageHTML = (request, errorMessage) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Protocol handler error</title>
  </head>
  <body bgcolor="white" text="black">
    <h1>Protocol handler error</h1>
    <p>If you can see this page, <a href="https://github.com/Bilup/desktop/issues" target="_blank" rel="noreferrer">please open a GitHub issue</a> or <a href="mailto:contact@bilup.org" target="_blank" rel="noreferrer">email us</a> with all the information below.</p>
    <pre>${escapeXML(errorMessage)}</pre>
    <pre>URL: ${escapeXML(request.url)}</pre>
    <pre>Version ${escapeXML(packageJSON.version)}, Electron ${escapeXML(process.versions.electron)}, Platform ${escapeXML(getPlatform())} ${escapeXML(process.arch)}, Distribution ${escapeXML(getDist())}</pre>
  </body>
</html>`;

const errorPageHeaders = {
  'content-type': 'text/html',
  'content-security-policy': 'default-src \'none\''
};

/**
 * @param {Metadata} metadata
 * @returns {Record<string, string>}
 */
const getBaseProtocolHeaders = metadata => {
  const result = {
    // Make sure Chromium always trusts our content-type and doesn't try anything clever
    'x-content-type-options': 'nosniff',
    // CORS support
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, X-Requested-With',
    'access-control-max-age': '86400'
  };

  // Optional Content-Security-Policy
  if (metadata.csp) {
    result['content-security-policy'] = metadata.csp;
  }

  // Don't allow things like extensiosn to embed custom protocols
  if (!metadata.embeddable) {
    result['x-frame-options'] = 'DENY';
  }

  return result;
};

/** @param {Metadata} metadata */
const createModernProtocolHandler = (metadata) => {
  const root = path.join(metadata.root, '/');
  const baseHeaders = getBaseProtocolHeaders(metadata);

  /**
   * @param {Request} request
   * @returns {Promise<Response>}
   */
  return async (request) => {
    const createErrorResponse = (error) => {
      console.error(error);
      return new Response(createErrorPageHTML(request, error), {
        status: 400,
        headers: {
          ...baseHeaders,
          ...errorPageHeaders
        }
      });
    };

    try {
      let parsedURL = new URL(request.url);
      if (parsedURL.pathname.endsWith('/') && metadata.directoryIndex) {
        parsedURL = new URL(metadata.directoryIndex, parsedURL);
      }

      // 解码 URL 编码的路径（如空格 %20）
      const decodedPathname = decodeURIComponent(parsedURL.pathname);
      let resolved = path.join(root, decodedPathname);
      if (!resolved.startsWith(root)) {
        return createErrorResponse(new Error('Path traversal blocked'));
      }

      let fileExtension = path.extname(resolved);
      if (!fileExtension && metadata.defaultExtension) {
        fileExtension = metadata.defaultExtension;
        resolved = `${resolved}${fileExtension}`;
      }

      const mimeType = MIME_TYPES.get(fileExtension);
      if (!mimeType) {
        return createErrorResponse(new Error(`Invalid file extension: ${fileExtension}`));
      }

      const relativePath = resolved.slice(root.length);

      if (metadata.brotli) {
        const data = await resolveBrotliData(metadata, relativePath);
        return new Response(data, {
          headers: {
            ...baseHeaders,
            'content-type': sniffContentType(data, mimeType)
          }
        });
      }

      const fileData = await resolvePlainFileData(metadata, relativePath, resolved);
      return new Response(fileData, {
        headers: {
          ...baseHeaders,
          'content-type': sniffContentType(fileData, mimeType)
        }
      });
    } catch (error) {
      return createErrorResponse(error);
    }
  };
};

/** @param {Metadata} metadata */
const createLegacyBrotliProtocolHandler = (metadata) => {
  const root = path.join(metadata.root, '/');
  const baseHeaders = getBaseProtocolHeaders(metadata);

  /**
   * @param {Electron.ProtocolRequest} request
   * @param {(result: {data: Buffer; statusCode?: number; headers?: Record<string, string>;}) => void} callback
   */
  return async (request, callback) => {
    const fsPromises = require('fs/promises');

    const returnErrorPage = (error) => {
      console.error(error);
      callback({
        data: Buffer.from(createErrorPageHTML(request, error)),
        statusCode: 400,
        headers: {
          ...baseHeaders,
          ...errorPageHeaders
        }
      });
    };

    try {
      let parsedURL = new URL(request.url);
      if (parsedURL.pathname.endsWith('/') && metadata.directoryIndex) {
        parsedURL = new URL(metadata.directoryIndex, parsedURL);
      }

      // 解码 URL 编码的路径（如空格 %20）
      const decodedPathname = decodeURIComponent(parsedURL.pathname);
      let resolved = path.join(root, decodedPathname);
      if (!resolved.startsWith(root)) {
        returnErrorPage(new Error('Path traversal blocked'));
        return;
      }

      let fileExtension = path.extname(resolved);
      if (!fileExtension && metadata.defaultExtension) {
        fileExtension = metadata.defaultExtension;
        resolved = `${resolved}${fileExtension}`;
      }

      const mimeType = MIME_TYPES.get(fileExtension);
      if (!mimeType) {
        returnErrorPage(new Error(`Invalid file extension: ${fileExtension}`));
        return;
      }

      // Reading it all into memory is not ideal, but we've had so many problems with streaming
      // files from the asar that I can settle with this.
      const relativePath = resolved.slice(root.length);
      const data = await resolveBrotliData(metadata, relativePath);

      callback({
        data,
        headers: {
          ...baseHeaders,
          'content-type': sniffContentType(data, mimeType)
        }
      });
    } catch (error) {
      returnErrorPage(error);
    }
  };
};

/** @param {Metadata} metadata */
const createLegacyFileProtocolHandler = (metadata) => {
  const root = path.join(metadata.root, '/');
  const baseHeaders = getBaseProtocolHeaders(metadata);

  /**
   * @param {Electron.ProtocolRequest} request
   * @param {(result: {path: string; statusCode?: number; headers?: Record<string, string>;}) => void} callback
   */
  return (request, callback) => {
    const returnErrorResponse = (error, errorPage) => {
      console.error(error);
      callback({
        status: 400,
        // All we can return is a file path, so we just have a few different ones baked in
        // for each error that we expect.
        path: path.join(__dirname, `../src-protocol-error/legacy-file/${errorPage}.html`),
        headers: {
          ...baseHeaders,
          ...errorPageHeaders
        }
      });
    };

    try {
      let parsedURL = new URL(request.url);
      if (parsedURL.pathname.endsWith('/') && metadata.directoryIndex) {
        parsedURL = new URL(metadata.directoryIndex, parsedURL);
      }

      // 解码 URL 编码的路径（如空格 %20）
      const decodedPathname = decodeURIComponent(parsedURL.pathname);
      let resolved = path.join(root, decodedPathname);
      if (!resolved.startsWith(root)) {
        returnErrorResponse(new Error('Path traversal blocked'), 'path-traversal');
        return;
      }

      let fileExtension = path.extname(resolved);
      if (!fileExtension && metadata.defaultExtension) {
        fileExtension = metadata.defaultExtension;
        resolved = `${resolved}${fileExtension}`;
      }

      const mimeType = MIME_TYPES.get(fileExtension);
      if (!mimeType) {
        returnErrorResponse(new Error(`Invalid file extension: ${fileExtension}`), 'invalid-extension');
        return;
      }

      callback({
        path: resolved,
        headers: {
          ...baseHeaders,
          'content-type': mimeType
        }
      });
    } catch (error) {
      returnErrorResponse(error, 'unknown');
    }
  };
};

app.whenReady().then(() => {
  for (const [scheme, metadata] of Object.entries(FILE_SCHEMES)) {
    // 记录 scheme，供运行时缓存目录按扩展库隔离（避免不同库同名扩展互相污染）
    metadata.scheme = scheme;
    // Electron 22 (used by Windows 7/8/8.1 build) does not support protocol.handle() or new Response()
    if (protocol.handle) {
      protocol.handle(scheme, createModernProtocolHandler(metadata));
    } else {
      if (metadata.brotli) {
        protocol.registerBufferProtocol(scheme, createLegacyBrotliProtocolHandler(metadata));
      } else {
        protocol.registerFileProtocol(scheme, createLegacyFileProtocolHandler(metadata));
      }
    }
  }
});

/**
 * 清空进程内缓存，把内存让给渲染进程。
 *
 * 只在渲染进程因为内存不足被终止之后调用（见 crash-messages.js）：重建渲染进程需要
 * 一大块连续内存，而主进程手里这几百 MB 缓存随时可以丢 —— 丢掉的代价只是下次请求
 * 重新读盘、重新解压，比渲染进程起不来划算得多。缓存本身是 LRU，不主动清也会在容量
 * 压力下自己淘汰，这里只是把"让出内存"提前到真正需要的时刻。
 */
const clearMemoryCache = () => {
  memoryCache.clear();
  memoryCacheBytes = 0;
};

/**
 * 编辑器窗口的关键文件（相对 tw-editor 根目录）。
 *
 * 这三个 HTML 与入口包是"窗口出现 → 首屏可用"这一段里必须等的东西，而且是**串行**
 * 等的：先读 HTML，解析完才发起到入口包的请求。把它们提前读进内存，等于把两次
 * asar 读盘从首屏的关键路径挪到了窗口构造之前。
 */
const EDITOR_CRITICAL_PATHS = [
  'gui/gui.html',
  'gui/index.js',
  'addons/addons.html',
  'settings/settings.html'
];

/**
 * 预热时允许读进来的总字节上限。
 *
 * 这些文件本来也会在第一次请求时进入同一个 LRU（预算见 MEMORY_CACHE_MAX_BYTES），
 * 预热只是把时间点提前，所以上限跟缓存预算保持一致即可，不会额外占内存。
 */
const PREWARM_MAX_BYTES = MEMORY_CACHE_MAX_BYTES;

/**
 * 第二阶段（static 下的积木图标/字体等零碎文件）的独立预算。
 *
 * 这些文件不是首屏必需的。如果和第一阶段共用整个缓存预算，启动 2.5 秒后主进程
 * 会迅速把缓存灌满，和首屏/项目加载争抢物理内存。给它们四分之一预算即可。
 */
const PREWARM_STATIC_MAX_BYTES = Math.floor(PREWARM_MAX_BYTES / 4);

/** 第二阶段跳过体积较大的文件，只预热真正零碎的小资源。 */
const PREWARM_STATIC_MAX_FILE_BYTES = 512 * 1024;

/**
 * 预热时的并发度。太高会跟真正要用的请求抢磁盘队列，反而拖慢首屏。
 */
const PREWARM_CONCURRENCY = 6;

/**
 * 后台预热编辑器资源，让首屏的关键路径上没有读盘。
 *
 * 为什么要做：网页端第二次打开编辑器时，HTML 与入口包都在浏览器 HTTP 磁盘缓存里，
 * 请求直接命中缓存；而桌面端的自定义协议**不经过 Chromium 的 HTTP 缓存**，
 * 每一个资源请求都由主进程现场读盘。对 `tw-editor` 而言这一层只有进程内 LRU 兜着，
 * 而 LRU 在进程刚起来时必然是空的 —— 于是每次启动都要为同一个几 MB 的入口包重付
 * 一次 asar 读盘，而且就发生在窗口刚出现、用户正盯着转圈的那一刻。
 *
 * 预热把这次读盘从"首屏关键路径"挪到"Electron 还在构造窗口"的那段时间里，两者天然
 * 重叠。第二阶段（积木图标与字体这类零碎小文件）刻意延后，避免和入口包抢 IO。
 *
 * 全程静默：任何一个文件不存在、读不动、asar 尚未就绪，都只是那一条不预热而已。
 */
const prewarmEditorAssets = () => {
  const metadata = FILE_SCHEMES['tw-editor'];
  if (!metadata) {
    // 方案表被改过：预热不是必需品，直接放弃。
    return;
  }
  const root = path.join(metadata.root, '/');
  const fsPromises = require('fs/promises');

  const warmOne = async (relativePath, budgetState, maxFileBytes) => {
    const key = memoryCacheKey(metadata.scheme, relativePath);
    if (memoryCacheGet(key)) {
      return 0;
    }
    const absolutePath = path.join(root, relativePath);
    if (!absolutePath.startsWith(root)) {
      return 0;
    }
    try {
      const data = await fsPromises.readFile(absolutePath);
      if (data.length > maxFileBytes || data.length > budgetState.remaining) {
        return 0;
      }
      budgetState.remaining -= data.length;
      memoryCacheSet(key, data);
      return data.length;
    } catch (error) {
      // 文件不在（dev 未构建、该主题未打包等）属于正常情况。
      return 0;
    }
  };

  const warmMany = async (relativePaths, budgetState, maxFileBytes = Infinity) => {
    const queue = relativePaths.slice();
    const workers = new Array(Math.min(PREWARM_CONCURRENCY, queue.length)).fill(null).map(async () => {
      while (queue.length > 0 && budgetState.remaining > 0) {
        await warmOne(queue.shift(), budgetState, maxFileBytes);
      }
    });
    await Promise.all(workers);
  };

  const collectStaticPaths = async (directory, prefix) => {
    /** @type {string[]} */
    const found = [];
    let entries;
    try {
      entries = await fsPromises.readdir(directory, {withFileTypes: true});
    } catch (error) {
      return found;
    }
    for (const entry of entries) {
      const relativePath = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        found.push(...await collectStaticPaths(path.join(directory, entry.name), `${relativePath}/`));
      } else {
        found.push(relativePath);
      }
    }
    return found;
  };

  // 第一阶段：首屏真正要等的几个文件，立刻开始，和窗口构造并行。
  // 预算只属于第一阶段；第二阶段有更小的独立预算（见 PREWARM_STATIC_MAX_BYTES）。
  warmMany(EDITOR_CRITICAL_PATHS, {remaining: PREWARM_MAX_BYTES}).then(() => {
    console.log(`[prewarm] editor critical assets ready (${memoryCacheBytes} bytes cached)`);
  }).catch(() => {});

  // 第二阶段：积木图标 / 字体这类零碎小文件，等首屏过去之后再补。
  // 它们的价值在于把"打开积木面板时集中爆发的一串小请求"从读盘变成命中内存。
  const staticTimer = setTimeout(() => {
    collectStaticPaths(path.join(metadata.root, 'static'), 'static/')
      .then((paths) => warmMany(
        paths,
        {remaining: PREWARM_STATIC_MAX_BYTES},
        PREWARM_STATIC_MAX_FILE_BYTES
      ))
      .then(() => {
        console.log(`[prewarm] editor static assets scanned (${memoryCacheBytes} bytes cached)`);
      })
      .catch(() => {});
  }, 2500);
  // 不要让这个后台任务把退出流程拖住。
  if (staticTimer && typeof staticTimer.unref === 'function') {
    staticTimer.unref();
  }
};

module.exports = {
  clearMemoryCache,
  prewarmEditorAssets
};
