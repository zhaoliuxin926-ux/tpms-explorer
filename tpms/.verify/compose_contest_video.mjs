/**
 * compose_contest_video.mjs —— TPMS Explorer v1.6 参赛版演示视频 · 合成脚本
 *
 * 读取 scene_times.json + raw.webm，自动：
 *   1. edge-tts 生成中文旁白（zh-CN-YunxiNeural，男声沉稳科研风）
 *      └─ 失败则降级为静音 + 字幕
 *   2. 对齐各段旁白时长到对应幕时长
 *   3. 生成 UTF-8 .srt 字幕（含硬烧 fallback）
 *   4. FFmpeg 合成 B 站直传标准 H.264 + AAC + 1600×900 + 30fps + yuv420p + faststart
 *
 * 产出：sim/out/contest_video/tpms_v1.6_contest_bilibili.mp4
 * 运行：node tpms/.verify/compose_contest_video.mjs
 */

import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.resolve(REPO, 'sim/out/contest_video');
mkdirSync(OUT, { recursive: true });

const FFMPEG = 'D:/Program Files (x86)/ACLOS/Cross/recorder-release/ffmpeg.exe';
const ffprobe = FFMPEG.replace('ffmpeg.exe', 'ffprobe.exe');
const PYTHON = 'python';

// Windows 中文字体（硬烧字幕用）
const CN_FONT = 'C:/Windows/Fonts/msyh.ttc'; // 微软雅黑

const TIMES_JSON = path.join(OUT, 'scene_times.json');
const FINAL_MP4 = path.join(OUT, 'tpms_v1.6_contest_bilibili.mp4');
const FINAL_SRT = path.join(OUT, 'tpms_v1.6_contest.srt');
const MIXED_WAV = path.join(OUT, 'mixed_audio.wav');

// ── 0. 读取时间戳 ───────────────────────────────────────────────
console.log('[0/6] 读取 scene_times.json');
if (!existsSync(TIMES_JSON)) {
  console.error('scene_times.json 不存在！先跑 gen_contest_video.mjs');
  process.exit(1);
}
const tData = JSON.parse(readFileSync(TIMES_JSON, 'utf8'));
const marks = tData.marks; // [{name, t}]

// 录屏 webm 文件名由 Playwright 随机生成（page@<hash>.webm），从 scene_times.json 里取
let RAW_WEBM = tData.videoPath;
if (!RAW_WEBM || !existsSync(RAW_WEBM)) {
  // 兜底：OUT 目录里找第一个 page@*.webm
  const files = readdirSync(OUT).filter((f) => /^page@.*\.webm$/.test(f));
  RAW_WEBM = files.length > 0 ? path.join(OUT, files[0]) : null;
}
if (!RAW_WEBM || !existsSync(RAW_WEBM)) {
  console.error('找不到录屏 webm 文件！');
  process.exit(1);
}
console.log(`  raw webm 路径 : ${RAW_WEBM}`);
const lastMarkT = marks[marks.length - 1].t;
const videoDur = lastMarkT; // 到最后一个 mark 的时长
console.log(`  录屏总时长      : ${videoDur.toFixed(2)}s`);

// ── 1. 分镜旁白台本 ─────────────────────────────────────────────
// 按幕边界（scene start → scene end）生成旁白，自动对齐到对应幕时长
const scenes = [];
function getMarkT(name) {
  const m = marks.find((x) => x.name === name);
  return m ? m.t : -1;
}

// 视频裁剪起点：幕 1 开始前 0.5s（裁掉冷启动白屏/等待段，开场直接进导览）
const trimStart = Math.max(0, getMarkT('s1_start') - 0.5);
const finalDur = lastMarkT - trimStart; // 成片精确总时长
console.log(`  裁剪起点 trimStart : ${trimStart.toFixed(2)}s（s1_start - 0.5）`);
console.log(`  成片精确总时长     : ${finalDur.toFixed(2)}s`);

const sceneSpecs = [
  { id: 1, name: '开场导览', startMark: 's1_start', endMark: 's1_end',
    narration: 'TPMS Explorer v1.6 —— 面向骨科多孔支架设计的仿生材料工程平台。60秒交互式导览，开启我们的旅程。' },
  { id: 2, name: '拓扑切换与场景向导', startMark: 's2_start', endMark: 's2_end',
    narration: '26族极小曲面与桁架拓扑，一键切换。场景向导支持骨科支架、压缩试样、换热多孔芯三类典型场景。以骨科多孔支架为例，Pareto前沿自动给出候选。' },
  { id: 3, name: '多构型同屏对比台', startMark: 's3_start', endMark: 's3_end',
    narration: '多构型同屏对比工作台，最多四组快照。五维雷达图覆盖模量、屈服、渗透率、比表面积与孔隙率。差异一眼可见，论文图表随时导出。' },
  { id: 4, name: 'T4实测样本一键验真', startMark: 's4_start', endMark: 's4_end',
    narration: '内置 ABAQUS T4 实测样本 —— 点 p60 即刻载入完整归档曲线。ISO 13314 反演与 Gibson-Ashby 代理同屏对标。三点实测曲线一键加载，三曲线实时对比。' },
  { id: 5, name: '科研设计报告卡', startMark: 's5_start', endMark: 's5_end',
    narration: '科研设计报告卡，单源标定参考带，骨长入参考带，诚实边界注记全部内置。HTML 报告与摘要图 PNG 一键导出。' },
  { id: 6, name: '收尾', startMark: 's6_start', endMark: 's6_end',
    narration: 'TPMS Explorer —— 从构型到交付，全链路零安装。欢迎体验。' },
];

for (const spec of sceneSpecs) {
  const start = getMarkT(spec.startMark);
  const end = getMarkT(spec.endMark);
  if (start < 0 || end < 0) {
    console.warn(`  跳过期 ${spec.id}（找不到时间戳）`);
    continue;
  }
  scenes.push({
    id: spec.id, name: spec.name,
    // 相对 trimStart 裁剪后的时间：SRT/音轨/视频共用同一零点
    clipStart: start - trimStart,
    clipEnd: end - trimStart,
    dur: end - start,
    narration: spec.narration,
  });
}

console.log(`  幕数量 : ${scenes.length}`);
for (const sc of scenes) {
  console.log(`    幕 ${sc.id} ${sc.name.padEnd(14)} clipStart=${sc.clipStart.toFixed(2)}s → clipEnd=${sc.clipEnd.toFixed(2)}s（幕长 ${sc.dur.toFixed(2)}s）`);
}

// ── 2. edge-tts 生成中文旁白（Python 子进程）─────────────────────
console.log('\n[1/6] edge-tts 生成中文旁白');
const VOICE = 'zh-CN-YunxiNeural';
const SPEECH_RATE = '-3%'; // 稍慢，科研风
const audioSegs = []; // [{ path, duration }]
let ttsOK = true;

// 先检查 edge-tts 是否可用
const ttsCheck = spawnSync(PYTHON, ['-c', 'import edge_tts; print("OK")'], { encoding: 'utf8', timeout: 10000 });
if (ttsCheck.status !== 0) {
  console.warn('  edge-tts 不可用，尝试安装...');
  spawnSync(PYTHON, ['-m', 'pip', 'install', 'edge-tts', '--quiet'], { encoding: 'utf8', timeout: 60000 });
  const ttsCheck2 = spawnSync(PYTHON, ['-c', 'import edge_tts; print("OK")'], { encoding: 'utf8', timeout: 10000 });
  if (ttsCheck2.status !== 0) { ttsOK = false; console.warn('  edge-tts 安装失败，降级为静音方案'); }
}

async function runTTS(text, outPath) {
  const py = `
import asyncio, edge_tts, sys
async def run():
    t = edge_tts.Communicate(text="${text.replace(/"/g, '\\"')}", voice="${VOICE}", rate="${SPEECH_RATE}")
    await t.save("${outPath.replace(/\\/g, '/')}")
asyncio.run(run())
print("OK")
`;
  const r = spawnSync(PYTHON, ['-c', py], { encoding: 'utf8', timeout: 120000 });
  return r.status === 0 && existsSync(outPath);
}

async function genAllNarration() {
  const TTS_DIR = path.join(OUT, 'tts_segs');
  mkdirSync(TTS_DIR, { recursive: true });

  for (const sc of scenes) {
    const segPath = path.join(TTS_DIR, `seg_${sc.id}_${sc.name.replace(/\s+/g, '_')}.mp3`);
    let ok = false;
    if (ttsOK) {
      ok = await runTTS(sc.narration, segPath);
    }
    if (!ok) {
      // 生成静音 MP3 占位（时长 = sc.dur）
      console.log(`  ⚠ 幕 ${sc.id} TTS 失败，生成 ${sc.dur.toFixed(1)}s 静音占位`);
      spawnSync(FFMPEG, [
        '-y', '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${sc.dur}`,
        '-c:a', 'libmp3lame', '-q:a', '2', segPath,
      ], { encoding: 'utf8', timeout: 30000 });
      ok = true; // 静音占位算成功
    } else {
      console.log(`  ✅ 幕 ${sc.id} TTS OK: ${sc.dur.toFixed(1)}s`);
    }
    audioSegs.push({ path: segPath, targetDur: sc.dur });
  }
}
await genAllNarration();

// ── 3. 旁白按 clipStart 精确对位（adelay + amix，不做无缝 concat）──────
console.log('\n[2/6] FFmpeg 按 clipStart 对位旁白（adelay + amix）');

const SEG_DIR = path.join(OUT, 'tts_segs');
const segFiles = [];
for (const f of scenes) {
  const candidates = readdirSync(SEG_DIR).filter((fn) => fn.startsWith(`seg_${f.id}_`));
  const segPath = candidates.length > 0 ? path.join(SEG_DIR, candidates[0]) : null;
  segFiles.push({ scene: f, segPath });
}

function probeDur(p) {
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', p,
  ], { encoding: 'utf8', timeout: 15000 });
  return parseFloat(r.stdout.trim()) || 0;
}

// 每段旁白先统一采样率/声道，再 adelay 到 clipStart（毫秒，双声道各一份）；
// 额外叠一条全长静音基准，amix 后总时长 = finalDur，音轨零点与视频/SRT 完全一致。
const ffmpegPadArgs = ['-y'];
const filterParts = [];
const mixLabels = [];
let inputIdx = 0;
for (const { scene, segPath } of segFiles) {
  const delayMs = Math.max(0, Math.round(scene.clipStart * 1000));
  if (segPath && existsSync(segPath)) {
    ffmpegPadArgs.push('-i', segPath);
  } else {
    // 缺失段落用静音占位，保持 amix 输入数一致
    console.warn(`  幕 ${scene.id} 原始 mp3 缺失，使用静音占位`);
    ffmpegPadArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=0.2');
  }
  filterParts.push(
    `[${inputIdx}:a]aresample=44100,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[a${scene.id}]`
  );
  mixLabels.push(`[a${scene.id}]`);
  console.log(`    幕 ${scene.id} 旁白 adelay = ${delayMs} ms（clipStart=${scene.clipStart.toFixed(2)}s）`);
  inputIdx++;
}
// 全长静音基准输入
ffmpegPadArgs.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${finalDur.toFixed(3)}`);
filterParts.push(`[${inputIdx}:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo[base]`);
mixLabels.push('[base]');

filterParts.push(
  `${mixLabels.join('')}amix=inputs=${mixLabels.length}:normalize=0:dropout_transition=0,atrim=duration=${finalDur.toFixed(3)},asetpts=PTS-STARTPTS[out]`
);

ffmpegPadArgs.push('-filter_complex', filterParts.join(';'));
ffmpegPadArgs.push('-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', MIXED_WAV);

const padResult = spawnSync(FFMPEG, ffmpegPadArgs, { encoding: 'utf8', timeout: 120000 });
if (padResult.status !== 0 || !existsSync(MIXED_WAV)) {
  console.error('  ❌ 旁白对位混音失败！');
  console.error('  stderr:', padResult.stderr?.split('\n').slice(-15).join('\n'));
  spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${finalDur.toFixed(3)}`, '-c:a', 'pcm_s16le', MIXED_WAV]);
  console.warn('  ⚠ 已降级为静音 WAV 音轨');
} else {
  console.log(`  ✅ 旁白对位完成，WAV 实测时长 ${probeDur(MIXED_WAV).toFixed(3)}s（目标 ${finalDur.toFixed(3)}s）`);
}

// ── 4. 生成 UTF-8 .srt 字幕文件 ───────────────────────────────────
console.log('\n[3/6] 生成 SRT 字幕');
function fmtTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

let srt = '';
for (let i = 0; i < scenes.length; i++) {
  const sc = scenes[i];
  srt += `${i + 1}\n`;
  srt += `${fmtTime(sc.clipStart)} --> ${fmtTime(sc.clipEnd)}\n`;
  // 字幕分两行以内，换行按标点
  const text = sc.narration;
  const half = Math.ceil(text.length / 2);
  let line1 = text.slice(0, half);
  let line2 = text.slice(half);
  // 在标点附近断开更好看
  const punc = '，。；：！？、';
  for (const p of punc) {
    const idx = line1.lastIndexOf(p);
    if (idx > half - 10 && idx < half + 10) {
      line1 = text.slice(0, idx + 1);
      line2 = text.slice(idx + 1);
      break;
    }
  }
  srt += `${line1}\n${line2}\n\n`;
}
writeFileSync(FINAL_SRT, srt, 'utf8');
console.log(`  ✅ SRT 已落盘：${FINAL_SRT}（${scenes.length} 条）`);
console.log(`     首条 : ${fmtTime(scenes[0].clipStart)} --> ${fmtTime(scenes[0].clipEnd)}`);
console.log(`     末条 : ${fmtTime(scenes[scenes.length - 1].clipStart)} --> ${fmtTime(scenes[scenes.length - 1].clipEnd)}`);

// ── 5. FFmpeg 合成成片 ────────────────────────────────────────────
console.log('\n[4/6] FFmpeg 合成成片');
console.log(`  输入 raw.webm : ${RAW_WEBM}`);
console.log(`  旁白音轨(WAV) : ${MIXED_WAV}`);
console.log(`  裁剪起点 trimStart : ${trimStart.toFixed(2)}s（视频/音轨/SRT 共用零点）`);

// 这个 FFmpeg 是 OBS 内嵌版：无 libx264/libmp3lame，但有 h264_mf + 原生 aac
// 两步策略：先做视频裁剪缩放，再硬烧字幕 + 混合音轨（试 subtitles filter）
// 如果硬烧失败就走软字幕 mux 方案

const srtEscaped = FINAL_SRT.replace(/\\/g, '/').replace(/:/g, '\\:');
const fontArg = existsSync(CN_FONT) ? `:force_style='FontName=Microsoft YaHei,FontSize=22'` : '';

const vfTrim = [
  `trim=start=${trimStart.toFixed(3)}:end=${lastMarkT.toFixed(3)}`,
  `setpts=PTS-STARTPTS`,
  `fps=30`,
  `scale=1600:900:flags=lanczos`,
].join(',');

const vfSub = vfTrim + `,subtitles='${srtEscaped}'${fontArg}`;

// 尝试硬烧字幕合成
const MP4_TMP = path.join(OUT, 'tpms_v1.6_contest_tmp.mp4');
const ffmpegSubArgs = [
  '-y',
  '-i', RAW_WEBM,
  '-i', MIXED_WAV,
  '-vf', vfSub,
  '-map', '0:v:0',
  '-map', '1:a:0',
  '-c:v', 'h264_mf',
  '-b:v', '5000k',
  '-pix_fmt', 'yuv420p',
  '-c:a', 'aac',
  '-b:a', '192k',
  '-ar', '44100',
  '-ac', '2',
  '-max_muxing_queue_size', '1024',
  MP4_TMP,
];

console.log('  尝试硬烧字幕 + h264_mf 编码 ...');
let encodeOK = false;
const subResult = spawnSync(FFMPEG, ffmpegSubArgs, { encoding: 'utf8', timeout: 600000 });
if (subResult.status === 0 && existsSync(MP4_TMP)) {
  encodeOK = true;
  // 直接重命名
  try { renameSync(MP4_TMP, FINAL_MP4); } catch {
    // 兜底：copy + del
    try { copyFileSync(MP4_TMP, FINAL_MP4); unlinkSync(MP4_TMP); } catch {}
  }
  console.log('  ✅ 硬烧字幕 + h264_mf 编码完成');
} else {
  const errTail = (subResult.stderr || '').split('\n').slice(-10).join('\n');
  console.warn('  ⚠ 硬烧字幕方案失败（subtitles filter 或 h264_mf 不支持）:', errTail);

  // 回退：不硬烧字幕，只用 h264_mf 做裁剪缩放，然后用软字幕 mux
  console.log('  回退到软字幕方案...');
  const ffmpegPlainArgs = [
    '-y',
    '-i', RAW_WEBM,
    '-i', MIXED_WAV,
    '-vf', vfTrim,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'h264_mf',
    '-b:v', '5000k',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '44100',
    '-ac', '2',
    '-max_muxing_queue_size', '1024',
    MP4_TMP,
  ];
  const plainResult = spawnSync(FFMPEG, ffmpegPlainArgs, { encoding: 'utf8', timeout: 600000 });
  if (plainResult.status === 0 && existsSync(MP4_TMP)) {
    encodeOK = true;
    // 软字幕 mux（SRT 作为 mov_text）
    const ffmpegSubMux = [
      '-y', '-i', MP4_TMP, '-i', FINAL_SRT,
      '-c', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=chi',
      FINAL_MP4,
    ];
    const muxResult = spawnSync(FFMPEG, ffmpegSubMux, { encoding: 'utf8', timeout: 120000 });
    if (muxResult.status === 0) {
      console.log('  ✅ 软字幕 MP4 mux 完成');
    } else {
      console.error('  ❌ 软字幕 mux 也失败');
      // 最终兜底：只有视频+音频，没字幕轨道
      spawnSync(FFMPEG, ['-y', '-i', MP4_TMP, '-c', 'copy', FINAL_MP4], { encoding: 'utf8', timeout: 60000 });
      console.warn('  ⚠ 最终兜底：无字幕轨道 MP4 + 独立 SRT');
    }
  } else {
    console.error('  ❌ h264_mf 也失败！尝试用默认编码器...');
    // 最终兜底：不指定编码器，让 FFmpeg 自动选
    spawnSync(FFMPEG, [
      '-y', '-i', RAW_WEBM, '-i', MIXED_WAV,
      '-vf', vfTrim,
      '-c:v', 'h264_nvenc', '-b:v', '5000k', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      '-max_muxing_queue_size', '1024',
      FINAL_MP4,
    ], { encoding: 'utf8', timeout: 600000 });
  }
}

// 清理临时文件
try { spawnSync('cmd', ['/c', 'del', '/Q', MP4_TMP], { encoding: 'utf8' }); } catch {}

// ── 6. 核验成片 ────────────────────────────────────────────────────
console.log('\n[5/6] 核验成片');
if (existsSync(FINAL_MP4)) {
  const sizeMB = (readFileSync(FINAL_MP4).length / 1024 / 1024).toFixed(2);
  console.log(`  文件大小 : ${sizeMB} MB`);

  // ffprobe 详细信息
  const probeOut = spawnSync(ffprobe, [
    '-v', 'error',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate,sample_rate,channels:format=duration,size',
    '-of', 'json',
    FINAL_MP4,
  ], { encoding: 'utf8', timeout: 15000 });

  try {
    const info = JSON.parse(probeOut.stdout);
    console.log(`  时长     : ${parseFloat(info.format.duration).toFixed(2)}s`);
    for (const s of info.streams) {
      if (s.codec_type === 'video') {
        console.log(`  视频流   : ${s.codec_name} ${s.width}x${s.height} ${s.r_frame_rate}fps`);
      } else if (s.codec_type === 'audio') {
        console.log(`  音频流   : ${s.codec_name} ${s.sample_rate}Hz ${s.channels}ch`);
      } else if (s.codec_type === 'subtitle') {
        console.log(`  字幕流   : ${s.codec_name} ✅`);
      }
    }
  } catch {
    console.log('  ffprobe 输出解析失败:', probeOut.stdout?.slice(0, 300));
  }
} else {
  console.error('  ❌ 最终 MP4 不存在！');
}

// 核验截图
console.log('\n[6/6] 核验截图');
const shotNames = ['shot_1_tour.png', 'shot_2_compare.png', 'shot_3_t4_fit.png', 'shot_4_report.png'];
let allShotsOK = true;
for (const s of shotNames) {
  const p = path.join(OUT, s);
  if (existsSync(p)) {
    const sz = readFileSync(p).length;
    console.log(`  ✅ ${s}  ${(sz / 1024).toFixed(1)} KB`);
  } else {
    console.log(`  ❌ ${s} 缺失`);
    allShotsOK = false;
  }
}

console.log(`\n=== 全部产物落盘目录 ===`);
console.log(`  ${OUT}`);
console.log(`  (该目录在 sim/.gitignore 的 out/ 规则下已被忽略，git status 不会污染仓库)`);
