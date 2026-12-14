/**
 * compose_contest_video.mjs —— TPMS Explorer v1.6 参赛版演示视频 · 合成脚本（v2 硬烧字幕版）
 *
 * 输入：scene_times.json（12 个 step，相对 rec_zero 的精确 start/end）+ page@*.webm + tts_segs/line_XX.mp3
 * 流程：
 *   1. trimStart = max(0, steps[0].start - 0.5) —— 视频/音轨/字幕共用零点
 *   2. Python Pillow 把 12 条字幕渲染成 1600×110 透明 RGBA PNG 字幕条
 *      （底部居中半透明深色圆角胶囊 + 微软雅黑粗体白字 + 黑色轻描边）
 *   3. 12 段旁白 adelay 到各自 clipStart + 全长静音基准 amix → 单一对齐 WAV
 *   4. FFmpeg filter_complex：trim/fps/scale + 12 层 overlay enable=between(t,...)
 *      硬烧字幕 → h264_mf + aac，只 map 一路音轨（绝不含 webm 原音轨）
 *   5. 自检：ffprobe 流规格 + silencedetect（中段静音 ≤6s）+ 6 幕抽帧
 *
 * 运行：node tpms/.verify/compose_contest_video.mjs
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.resolve(REPO, 'sim/out/contest_video');
const CAP_DIR = path.join(OUT, 'captions');
const FRAME_DIR = path.join(OUT, 'verify_frames');
mkdirSync(CAP_DIR, { recursive: true });
mkdirSync(FRAME_DIR, { recursive: true });

const FFMPEG = 'D:/Program Files (x86)/ACLOS/Cross/recorder-release/ffmpeg.exe';
const FFPROBE = FFMPEG.replace('ffmpeg.exe', 'ffprobe.exe');
const PYTHON = 'python';
const FONT_BOLD = 'C:/Windows/Fonts/msyhbd.ttc';

const TIMES_JSON = path.join(OUT, 'scene_times.json');
const FINAL_MP4 = path.join(OUT, 'tpms_v1.6_contest_bilibili.mp4');
const FINAL_SRT = path.join(OUT, 'tpms_v1.6_contest.srt');
const MIXED_WAV = path.join(OUT, 'mixed_audio.wav');

// ── 0. 读取 steps 与录屏 ──────────────────────────────────────────
console.log('[0/7] 读取 scene_times.json');
if (!existsSync(TIMES_JSON)) { console.error('先跑 gen_contest_video.mjs'); process.exit(1); }
const tData = JSON.parse(readFileSync(TIMES_JSON, 'utf8'));
const steps = tData.steps;
if (!Array.isArray(steps) || steps.length === 0) { console.error('steps 为空'); process.exit(1); }

let RAW_WEBM = tData.videoPath;
if (!RAW_WEBM || !existsSync(RAW_WEBM)) {
  const files = readdirSync(OUT).filter((f) => /^page@.*\.webm$/.test(f));
  RAW_WEBM = files.length > 0 ? path.join(OUT, files[0]) : null;
}
if (!RAW_WEBM || !existsSync(RAW_WEBM)) { console.error('找不到录屏 webm'); process.exit(1); }

const trimStart = Math.max(0, steps[0].start - 0.5);
const lastT = tData.allDone;
const finalDur = +(lastT - trimStart).toFixed(3);
for (const s of steps) {
  s.clipStart = +(s.start - trimStart).toFixed(3);
  s.clipEnd = +(s.end - trimStart).toFixed(3);
}
// 字幕显示区间：从本句开始一直挂到下一句开始（无空档闪烁），末条挂到片尾
for (let i = 0; i < steps.length; i++) {
  steps[i].capEnd = i + 1 < steps.length ? steps[i + 1].clipStart : finalDur;
}
console.log(`  webm       : ${RAW_WEBM}`);
console.log(`  trimStart  : ${trimStart.toFixed(3)}s，成片总时长 ${finalDur.toFixed(3)}s`);
for (const s of steps) {
  console.log(`    句 ${String(s.line).padStart(2, '0')}（幕 ${s.sceneId}）${s.clipStart.toFixed(2)} → ${s.clipEnd.toFixed(2)}s，字幕挂到 ${s.capEnd.toFixed(2)}s，旁白 ${s.ttsDur}s`);
}

function probeDur(p) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', p], { encoding: 'utf8', timeout: 15000 });
  return parseFloat(r.stdout.trim()) || 0;
}

// ── 1. Pillow 渲染 12 张字幕条 PNG ────────────────────────────────
console.log('\n[1/7] Pillow 渲染字幕条（1600×110 RGBA 胶囊）');
const capList = steps.map((s) => ({ file: path.join(CAP_DIR, `cap_${String(s.line).padStart(2, '0')}.png`).replace(/\\/g, '/'), text: s.caption }));
const capsJsonPath = path.join(CAP_DIR, 'caps.json');
writeFileSync(capsJsonPath, JSON.stringify(capList, null, 2), 'utf8');
const capsJsonPy = capsJsonPath.replace(/\\/g, '/');

const pyRender = `
import json, os
from PIL import Image, ImageDraw, ImageFont
FONT = r"${FONT_BOLD}"
W, H = 1600, 110
MAXW = 1400
items = json.load(open(r"${capsJsonPy}", encoding='utf-8'))
for it in items:
    text = it['text']
    size = 30
    while size >= 26:
        font = ImageFont.truetype(FONT, size)
        tmp = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
        lines, cur = [], ''
        for ch in text:
            trial = cur + ch
            if tmp.textlength(trial, font=font) > MAXW and cur:
                lines.append(cur); cur = ch
            else:
                cur = trial
        if cur: lines.append(cur)
        if len(lines) <= 2:
            break
        size -= 2
    if len(lines) > 2:
        lines = [lines[0], ''.join(lines[1:])]
    lh = size + 12
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    widths = [dr.textlength(t, font=font) for t in lines]
    bw = int(max(widths) + 72)
    bh = lh * len(lines) + 26
    bx = (W - bw) // 2
    by = (H - bh) // 2
    dr.rounded_rectangle([bx, by, bx + bw, by + bh], radius=20, fill=(8, 12, 24, 205))
    y = by + 13
    for t, w in zip(lines, widths):
        dr.text(((W - w) / 2, y), t, font=font, fill=(255, 255, 255, 255),
                stroke_width=1, stroke_fill=(0, 0, 0, 255))
        y += lh
    img.save(it['file'])
    # 同步输出 RGBA 原始字节流：OBS 内嵌 FFmpeg 无 PNG 解码器，
    # 用 -f rawvideo -pixel_format rgba 直接喂像素，绕开一切图像编解码依赖
    with open(it['file'].replace('.png', '.rgba'), 'wb') as fp:
        fp.write(img.tobytes())
    print('OK', os.path.basename(it['file']), 'size', size, 'lines', len(lines))
`;
const pyR = spawnSync(PYTHON, ['-c', pyRender], { encoding: 'utf8', timeout: 120000 });
console.log(pyR.stdout?.trim());
if (pyR.status !== 0) { console.error('Pillow 渲染失败:', pyR.stderr); process.exit(1); }
for (const c of capList) {
  if (!existsSync(c.file)) { console.error('字幕条缺失: ' + c.file); process.exit(1); }
}

// ── 2. 旁白 adelay + amix 对位混音（单音轨、零重叠）─────────────────
console.log('\n[2/7] 旁白对位混音');
const mixArgs = ['-y'];
const filters = [];
const labels = [];
let n = 0;
for (const s of steps) {
  const p = path.join(OUT, s.tts);
  const delayMs = Math.max(0, Math.round(s.clipStart * 1000));
  if (existsSync(p)) mixArgs.push('-i', p);
  else mixArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=0.2');
  filters.push(`[${n}:a]aresample=44100,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[a${s.line}]`);
  labels.push(`[a${s.line}]`);
  n++;
}
mixArgs.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${finalDur}`);
filters.push(`[${n}:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo[base]`);
labels.push('[base]');
filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,atrim=duration=${finalDur},asetpts=PTS-STARTPTS[out]`);
mixArgs.push('-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', MIXED_WAV);
const mixR = spawnSync(FFMPEG, mixArgs, { encoding: 'utf8', timeout: 120000 });
if (mixR.status !== 0 || !existsSync(MIXED_WAV)) {
  console.error('混音失败:', mixR.stderr?.split('\n').slice(-12).join('\n'));
  process.exit(1);
}
console.log(`  ✅ WAV 时长 ${probeDur(MIXED_WAV).toFixed(3)}s（目标 ${finalDur}s）`);

// ── 3. SRT 留存 ───────────────────────────────────────────────────
function fmtTime(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60), ms = Math.floor((sec % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}
let srt = '';
steps.forEach((s, i) => {
  srt += `${i + 1}\n${fmtTime(s.clipStart)} --> ${fmtTime(s.capEnd)}\n${s.caption}\n\n`;
});
writeFileSync(FINAL_SRT, srt, 'utf8');
console.log(`\n[3/7] SRT 留存：首条 ${fmtTime(steps[0].clipStart)}，末条 ${fmtTime(steps[steps.length - 1].clipStart)} --> ${fmtTime(finalDur)}`);

// ── 4. overlay 硬烧字幕 + 合成 ────────────────────────────────────
console.log('\n[4/7] FFmpeg overlay 硬烧字幕 + h264_mf 编码');
const args = ['-y', '-i', RAW_WEBM, '-i', MIXED_WAV];
for (const c of capList) {
  // 单帧 rawvideo：overlay 默认 eof_action=repeat，末帧保持 + enable 区间控制显隐
  args.push('-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '1600x110',
    '-framerate', '30', '-i', c.file.replace(/\.png$/, '.rgba'));
}

const fc = [];
fc.push(`[0:v]trim=start=${trimStart.toFixed(3)}:end=${lastT.toFixed(3)},setpts=PTS-STARTPTS,fps=30,scale=1600:900:flags=lanczos[v0]`);
for (let i = 0; i < steps.length; i++) {
  const s = steps[i];
  const inLabel = i === 0 ? 'v0' : `v${i}`;
  const outLabel = `v${i + 1}`;
  fc.push(`[${inLabel}][${i + 2}:v]overlay=0:H-128:enable='between(t,${s.clipStart.toFixed(3)},${s.capEnd.toFixed(3)})'[${outLabel}]`);
}
const vout = `v${steps.length}`;
args.push('-filter_complex', fc.join(';'));
args.push('-map', `[${vout}]`, '-map', '1:a:0'); // 仅一路音轨：对齐后的 WAV
args.push('-c:v', 'h264_mf', '-b:v', '5000k', '-pix_fmt', 'yuv420p');
args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2');
args.push('-max_muxing_queue_size', '1024', '-t', finalDur.toFixed(3), FINAL_MP4);

const encR = spawnSync(FFMPEG, args, { encoding: 'utf8', timeout: 600000 });
if (encR.status !== 0 || !existsSync(FINAL_MP4)) {
  console.error('  ❌ 合成失败:', encR.stderr?.split('\n').slice(-25).join('\n'));
  process.exit(1);
}
console.log('  ✅ 硬烧字幕成片完成');

// ── 5. ffprobe 核验：流规格 + 音轨数 ──────────────────────────────
console.log('\n[5/7] ffprobe 核验');
const probeR = spawnSync(FFPROBE, ['-v', 'error', '-show_entries',
  'stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels:format=duration,size',
  '-of', 'json', FINAL_MP4], { encoding: 'utf8', timeout: 15000 });
const info = JSON.parse(probeR.stdout);
const audioStreams = info.streams.filter((s) => s.codec_type === 'audio');
console.log(`  时长 ${parseFloat(info.format.duration).toFixed(3)}s，大小 ${(info.format.size / 1048576).toFixed(2)} MB`);
for (const s of info.streams) {
  if (s.codec_type === 'video') console.log(`  视频: ${s.codec_name} ${s.width}x${s.height} ${s.r_frame_rate}`);
  if (s.codec_type === 'audio') console.log(`  音频: ${s.codec_name} ${s.sample_rate}Hz ${s.channels}ch`);
}
console.log(`  音频流数量 = ${audioStreams.length}${audioStreams.length === 1 ? ' ✅' : ' ❌ 必须为 1'}`);

// ── 6. silencedetect 自检 ─────────────────────────────────────────
console.log('\n[6/7] 静音检测（noise=-45dB，只列 ≥5s 段）');
const sd = spawnSync(FFMPEG, ['-i', FINAL_MP4, '-af', 'silencedetect=noise=-45dB:d=5', '-f', 'null', '-'],
  { encoding: 'utf8', timeout: 300000 });
const sdLines = (sd.stderr || '').split('\n').filter((l) => /silence_(start|end)/.test(l));
if (sdLines.length === 0) console.log('  ✅ 无 ≥5s 静音段');
else {
  console.log(sdLines.join('\n'));
  const midSilence = sdLines.filter((l) => {
    const m = l.match(/silence_start:\s*([\d.]+)/);
    return m && parseFloat(m[1]) > 2 && parseFloat(m[1]) < finalDur - 8;
  });
  console.log(midSilence.length === 0 ? '  ✅ 中段无 ≥5s 静音' : '  ⚠ 中段存在长静音，需检查');
}

// ── 7. 6 幕抽帧（rawvideo 输出 + Pillow 转 PNG，绕开 ffmpeg 图像编码器）──
console.log('\n[7/7] 6 幕代表时刻抽帧');
const frameJobs = [];
for (let sceneId = 1; sceneId <= 6; sceneId++) {
  const first = steps.find((s) => s.sceneId === sceneId);
  if (!first) continue;
  const t = Math.min(first.clipStart + 2, finalDur - 1);
  frameJobs.push({ sceneId, t: +t.toFixed(2), out: path.join(FRAME_DIR, `scene_${sceneId}.png`).replace(/\\/g, '/') });
}
writeFileSync(path.join(FRAME_DIR, 'jobs.json'), JSON.stringify(frameJobs, null, 2), 'utf8');
const pyFrames = `
import json, subprocess
from PIL import Image
jobs = json.load(open(r"${path.join(FRAME_DIR, 'jobs.json').replace(/\\/g, '/')}", encoding='utf-8'))
for j in jobs:
    r = subprocess.run([r"${FFMPEG}", '-ss', str(j['t']), '-i', r"${FINAL_MP4}",
                        '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
                       capture_output=True)
    data = r.stdout
    if len(data) < 1600 * 900 * 3:
        print('FAIL', j['sceneId'], len(data)); continue
    Image.frombytes('RGB', (1600, 900), data[:1600 * 900 * 3]).save(j['out'])
    print('OK scene', j['sceneId'], '@', j['t'], 's')
`;
const fr = spawnSync(PYTHON, ['-c', pyFrames], { encoding: 'utf8', timeout: 180000 });
console.log(fr.stdout?.trim());
if (fr.status !== 0) console.error('抽帧异常:', fr.stderr?.slice(-500));
console.log(`\n成片: ${FINAL_MP4}`);
