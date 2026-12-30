import { spawn } from 'node:child_process';
import type { AppSettings, QualityOption, StreamInfo, StreamLine } from '../../shared/types';
import { buildPlatformHeaders, buildStreamProxyPath, DESKTOP_UA, MOBILE_UA, proxyFetch } from '../proxy';
import type { PlatformStatusResult } from './bilibili';

const DOUYU_DID = '10000000000000000000000000001501';

// 缓存斗鱼短号/靓号（如 6657 -> 6979222）到真实长房号的映射
const vanityRidCache = new Map<string, string>();

async function resolveDouyuRealRoomId(roomId: string, settings?: AppSettings): Promise<string | null> {
  const cached = vanityRidCache.get(roomId);
  if (cached) return cached;

  const headers = buildPlatformHeaders('douyu', settings, roomId, { 'User-Agent': MOBILE_UA });
  const resp = await proxyFetch(`https://m.douyu.com/${encodeURIComponent(roomId)}`, {
    headers,
    timeoutMs: 10000,
  });
  if (!resp.ok) return null;
  const html = await resp.text();
  const match = html.match(/"rid"\s*:\s*(\d+)/) || html.match(/"room_id"\s*:\s*(\d+)/);
  if (match && match[1] && match[1] !== roomId) {
    if (vanityRidCache.size >= 200) {
      const oldest = vanityRidCache.keys().next().value;
      if (oldest) vanityRidCache.delete(oldest);
    }
    vanityRidCache.set(roomId, match[1]);
    return match[1];
  }
  return null;
}

async function fetchDouyuBetard(queryId: string, settings?: AppSettings): Promise<any | null> {
  const headers = buildPlatformHeaders('douyu', settings, queryId);
  const resp = await proxyFetch(`https://www.douyu.com/betard/${encodeURIComponent(queryId)}`, {
    headers,
    timeoutMs: 10000,
  });
  if (!resp.ok) return null;
  const text = await resp.text();
  try {
    const json = JSON.parse(text);
    return json?.room?.room_id ? json.room : null;
  } catch {
    return null;
  }
}

/**
 * 在开启了 Node C++ 权限限制（无文件、无子进程、无原生模块）、清空环境变量且禁用了网络与模块加载器的
 * 独立短期子进程中计算斗鱼动态签名，防止远端混淆脚本逃逸至主进程或窃取内存中的用户配置。
 */
const ISOLATED_SIGN_WORKER_SCRIPT = `
'use strict';
const crypto = require('node:crypto');
const vm = require('node:vm');
const Module = require('node:module');

// 彻底封死子进程在执行不可信脚本期间加载任何内置/外部模块或访问网络的能力
Module._load = function () {
  throw new Error('Module loading is disabled in sign sandbox');
};
try { delete globalThis.fetch; } catch {}
try { delete globalThis.WebSocket; } catch {}

const chunks = [];
let total = 0;
process.stdin.on('data', (c) => {
  total += c.length;
  if (total > 512 * 1024) process.exit(2);
  chunks.push(c);
});

process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const realRoomId = String(payload.realRoomId || '');
    const did = String(payload.did || '');
    const tt = String(payload.tt || '');
    const ua = String(payload.ua || '');
    const jsCode = String(payload.jsCode || '');

    if (!/^\\d{1,12}$/.test(realRoomId) || !/^[0-9a-f]{16,64}$/i.test(did) || !/^\\d{8,14}$/.test(tt)) {
      throw new Error('Invalid Douyu sign arguments');
    }

    const md5Hex = (msg) => crypto.createHash('md5').update(String(msg), 'utf8').digest('hex');
    const CryptoJS = Object.freeze({
      MD5: (msg) => Object.freeze({ toString: () => md5Hex(msg) }),
    });

    const sandbox = {
      CryptoJS,
      window: null,
      self: null,
      document: {},
      location: { href: 'https://www.douyu.com/' + realRoomId },
      navigator: { userAgent: ua },
      console: { log: () => {}, warn: () => {}, error: () => {} },
      btoa: (str) => Buffer.from(String(str), 'binary').toString('base64'),
      atob: (b64) => Buffer.from(String(b64), 'base64').toString('binary'),
      __rid: realRoomId,
      __did: did,
      __tt: tt,
      __signResult: '',
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;

    const patched = jsCode.replace(/var\\s+v\\s*=/, 'var __douyu_v =');
    const script = patched + '\\nif (typeof ub98484234 !== "function") throw new Error("ub98484234 missing");\\n__signResult = ub98484234(__rid, __did, __tt);';
    const ctx = vm.createContext(sandbox, {
      codeGeneration: { strings: true, wasm: false },
    });
    vm.runInContext(script, ctx, { timeout: 2000 });

    const res = String(sandbox.__signResult || '');
    if (!/^v=\\d+&did=[0-9a-f]+&tt=\\d+&sign=[0-9a-f]{32}$/i.test(res) && !res.includes('sign=')) {
      throw new Error('Malformed sign output');
    }
    process.stdout.write(JSON.stringify({ ok: true, signResult: res }));
    process.exit(0);
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'Sign failed' }));
    process.exit(1);
  }
});
`;

function getNodePermissionArgs(): string[] {
  const major = Number((process.versions.node || '0').split('.')[0]);
  if (major >= 22) return ['--permission', '--no-warnings'];
  if (major >= 20) return ['--experimental-permission', '--no-warnings'];
  return ['--no-warnings'];
}

export function runDouyuSignJsIsolated(
  jsCode: string,
  realRoomId: string,
  did: string,
  tt: string
): Promise<string> {
  if (!/^\d{1,12}$/.test(realRoomId)) {
    return Promise.reject(new Error(`非法的斗鱼房间号: ${realRoomId}`));
  }
  if (jsCode.length > 256 * 1024) {
    return Promise.reject(new Error('斗鱼签名脚本体积异常超限'));
  }

  return new Promise((resolve, reject) => {
    const args = [...getNodePermissionArgs(), '-e', ISOLATED_SIGN_WORKER_SCRIPT];
    const child = spawn(process.execPath, args, {
      // 清空全部宿主环境变量，仅保留让 Electron 二进制以纯 Node 模式运行的标志
      env: { ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const outChunks: Buffer[] = [];
    let outLen = 0;
    let settled = false;

    const killTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error('斗鱼签名沙箱执行超时'));
      }
    }, 3500);

    child.stdout.on('data', (chunk: Buffer) => {
      outLen += chunk.length;
      if (outLen <= 16 * 1024) {
        outChunks.push(chunk);
      }
    });

    child.on('error', (err) => {
      clearTimeout(killTimer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', () => {
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      try {
        const parsed = JSON.parse(Buffer.concat(outChunks).toString('utf-8'));
        if (parsed?.ok && typeof parsed.signResult === 'string' && parsed.signResult.includes('sign=')) {
          resolve(parsed.signResult);
        } else {
          reject(new Error(parsed?.error || '斗鱼签名生成失败'));
        }
      } catch {
        reject(new Error('斗鱼签名子进程输出异常'));
      }
    });

    child.stdin.on('error', () => {});
    child.stdin.end(
      JSON.stringify({
        jsCode,
        realRoomId,
        did,
        tt,
        ua: DESKTOP_UA,
      })
    );
  });
}

export async function fetchDouyuStatus(roomId: string, settings?: AppSettings): Promise<PlatformStatusResult> {
  const mappedId = vanityRidCache.get(roomId) || roomId;
  let room = await fetchDouyuBetard(mappedId, settings);

  // 对斗鱼短号/靓号（如 6657）或英文房号，betard 会返回 HTML，通过 m.douyu.com 自动解析真实长房号重试
  if (!room) {
    const resolvedId = await resolveDouyuRealRoomId(roomId, settings);
    if (resolvedId) {
      room = await fetchDouyuBetard(resolvedId, settings);
    }
  }

  if (!room || !room.room_id) {
    throw new Error(`未能找到斗鱼房间 ${roomId}（请确认房号或链接有效）`);
  }

  const realRoomId = String(room.room_id);
  const showStatus = Number(room.show_status);
  const videoLoop = Number(room.videoLoop || 0);
  const isLive = showStatus === 1 && videoLoop !== 1;
  const avatar = room.avatar?.big || room.avatar?.middle || room.avatar?.small || '';
  const cover = room.room_pic || room.room_src || '';
  const hot = room.room_biz_all?.hot;
  const viewers = typeof hot === 'string' || typeof hot === 'number' ? Number(hot) || undefined : undefined;

  return {
    roomId,
    realRoomId,
    name: room.nickname || room.owner_name || `斗鱼房间 ${realRoomId}`,
    avatar: avatar ? avatar.replace(/^http:/, 'https:') : undefined,
    cover: cover ? cover.replace(/^http:/, 'https:') : undefined,
    title: room.room_name || '',
    areaName: room.second_lvl_name || room.cate_name || '',
    isLive,
    isReplay: showStatus === 1 && videoLoop === 1,
    viewers,
    url: `https://www.douyu.com/${realRoomId}`,
  };
}

async function fetchDouyuSignParams(realRoomId: string, settings?: AppSettings): Promise<{ signQuery: string; did: string; tt: string }> {
  const did = DOUYU_DID;
  const tt = String(Math.floor(Date.now() / 1000));
  const headers = buildPlatformHeaders('douyu', settings, realRoomId);

  try {
    const encResp = await proxyFetch(
      `https://www.douyu.com/swf_api/homeH5Enc?rids=${encodeURIComponent(realRoomId)}`,
      { headers, timeoutMs: 10000 }
    );
    if (encResp.ok) {
      const encJson = JSON.parse(await encResp.text());
      const jsCode: string | undefined = encJson?.data?.[`room${realRoomId}`];
      if (jsCode && jsCode.includes('ub98484234')) {
        const signQuery = await runDouyuSignJsIsolated(jsCode, realRoomId, did, tt);
        return { signQuery, did, tt };
      }
    }
  } catch {
    // 回退到页面源码提取
  }

  const pageResp = await proxyFetch(`https://www.douyu.com/${encodeURIComponent(realRoomId)}`, {
    headers,
    timeoutMs: 12000,
  });
  if (!pageResp.ok) {
    throw new Error(`斗鱼页面请求失败: HTTP ${pageResp.status}`);
  }
  const html = await pageResp.text();
  const match =
    html.match(/(vdwdae325w_64we[\s\S]*?function\s+ub98484234[\s\S]*?return\s+eval\(strc\)\([^)]*\);?\s*})/i) ||
    html.match(/(function\s+ub98484234\s*\([\s\S]*?<\/script>)/i);
  if (!match) {
    throw new Error('未能从斗鱼页面提取加密函数 ub98484234');
  }
  const jsCode = match[1].replace(/<\/script>[\s\S]*$/, '');
  const signQuery = await runDouyuSignJsIsolated(jsCode, realRoomId, did, tt);
  return { signQuery, did, tt };
}

export async function fetchDouyuStream(
  roomId: string,
  quality?: string,
  settings?: AppSettings
): Promise<StreamInfo> {
  const status = await fetchDouyuStatus(roomId, settings);
  if (!status.isLive) {
    return {
      platform: 'douyu',
      roomId,
      realRoomId: status.realRoomId,
      isLive: false,
      isReplay: status.isReplay,
      title: status.title,
      name: status.name,
      avatar: status.avatar,
      cover: status.cover,
      viewers: status.viewers,
      qualities: [],
      lines: [],
      message: status.isReplay ? '当前为轮播状态' : '主播暂未开播',
    };
  }

  const { signQuery } = await fetchDouyuSignParams(status.realRoomId, settings);
  const rate = quality && /^\d+$/.test(quality) ? quality : '0';
  const headers = buildPlatformHeaders('douyu', settings, status.realRoomId, {
    'Content-Type': 'application/x-www-form-urlencoded',
  });

  // 必须使用 iar=0&ive=0 关闭斗鱼服务端自动降码率，否则免登录会被强制锁在 900k 高清
  const postBody = `${signQuery}&cdn=&rate=${rate}&ver=Douyu_223061205&iar=0&ive=0&hevc=0&fa=0`;
  const playResp = await proxyFetch(
    `https://www.douyu.com/lapi/live/getH5Play/${encodeURIComponent(status.realRoomId)}`,
    {
      method: 'POST',
      headers,
      body: postBody,
      timeoutMs: 12000,
    }
  );
  if (!playResp.ok) {
    throw new Error(`斗鱼播放接口异常: HTTP ${playResp.status}`);
  }
  const playJson = JSON.parse(await playResp.text());
  if (playJson.error !== 0 || !playJson.data?.rtmp_url || !playJson.data?.rtmp_live) {
    throw new Error(playJson.msg || `斗鱼流地址获取失败 (code=${playJson.error})`);
  }

  const d = playJson.data;
  const rtmpUrl = String(d.rtmp_url).replace(/^http:/, 'https:');
  const rtmpLive = String(d.rtmp_live);
  const primaryUrl = `${rtmpUrl}/${rtmpLive}`;

  const qualities: QualityOption[] = Array.isArray(d.multirates)
    ? d.multirates.map((m: { name: string; rate: number; bit?: number }) => ({
        id: String(m.rate),
        label: m.name || `清晰度 ${m.rate}`,
        bitrate: m.bit,
      }))
    : [{ id: '0', label: '原画' }];

  const lines: StreamLine[] = [
    {
      id: `douyu-${d.rtmp_cdn || 'default'}`,
      label: `FLV ${d.rtmp_cdn ? `(${d.rtmp_cdn})` : '主线路'}`,
      type: 'flv',
      url: primaryUrl,
      proxyUrl: buildStreamProxyPath(primaryUrl, 'douyu', status.realRoomId),
    },
  ];

  const cdns: Array<{ cdn: string; name?: string }> = Array.isArray(d.cdnsWithName) ? d.cdnsWithName : [];
  if (cdns.length > 1) {
    const extraCdn = cdns.find((c) => c.cdn && c.cdn !== d.rtmp_cdn);
    if (extraCdn) {
      try {
        const altBody = `${signQuery}&cdn=${encodeURIComponent(extraCdn.cdn)}&rate=${rate}&ver=Douyu_223061205&iar=0&ive=0&hevc=0&fa=0`;
        const altResp = await proxyFetch(
          `https://www.douyu.com/lapi/live/getH5Play/${encodeURIComponent(status.realRoomId)}`,
          { method: 'POST', headers, body: altBody, timeoutMs: 8000 }
        );
        if (altResp.ok) {
          const altJson = JSON.parse(await altResp.text());
          if (altJson.error === 0 && altJson.data?.rtmp_url && altJson.data?.rtmp_live) {
            const altUrl = `${String(altJson.data.rtmp_url).replace(/^http:/, 'https:')}/${altJson.data.rtmp_live}`;
            lines.push({
              id: `douyu-${extraCdn.cdn}`,
              label: `FLV 备线 (${extraCdn.name || extraCdn.cdn})`,
              type: 'flv',
              url: altUrl,
              proxyUrl: buildStreamProxyPath(altUrl, 'douyu', status.realRoomId),
            });
          }
        }
      } catch {
        // 备用线路拉取失败不影响主线路播放
      }
    }
  }

  return {
    platform: 'douyu',
    roomId,
    realRoomId: status.realRoomId,
    isLive: true,
    title: status.title,
    name: status.name,
    avatar: status.avatar,
    cover: status.cover,
    viewers: status.viewers,
    qualities,
    currentQuality: String(d.rate ?? rate),
    lines,
  };
}
