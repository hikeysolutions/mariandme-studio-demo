// Stands in for the studio server in the public audit copy. Everything stays in this browser.
const KEY = 'mm-demo-v1';
const files = {};  // recorded videos, by "kind:version"; gone after a reload
let job = null;
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || [SAMPLE.plan]; } catch (e) { return [SAMPLE.plan]; } };
const latest = () => saved().at(-1);
const view = () => ({plan: structuredClone(latest()), versions: saved().map((p) => p.version), sources: SAMPLE.sources, spellings: SAMPLE.spellings,
  files: {draft: !!files['draft:' + latest().version], final: !!files['final:' + latest().version]}, render: job});
const realFetch = window.fetch.bind(window);
const answer = (data, status = 200) => new Response(JSON.stringify(data), {status});

window.fetch = async (url, options = {}) => {
  if (url === '/state') return answer(view());
  if (!['/save', '/approve', '/draft', '/render', '/restyle', '/layout'].includes(url)) return realFetch(url, options);
  if (url === '/layout') return new Response('{}', {status: 200});
  const body = JSON.parse(options.body || '{}');
  if (url === '/restyle') {
    // A browser stand-in for the director: applies the recipe's pacing, motion, transitions, zoom and captions.
    const p = body.plan, r = SAMPLE.recipes[p.recipe];
    let m = 0, t = 0;
    for (const c of p.clips) {
      if (!c.fx) continue;
      if (c.mute) { c.fx.motion = r.motion[m++ % r.motion.length]; c.end = Math.min(c.end, c.start + r.silent_shot); }
      if (c.fx.transition) c.fx.transition = r.transitions[t++ % r.transitions.length];
      if (c.fx.punch) c.fx.punch.scale = r.zoom_scale;
    }
    p.captions = {words: 'auto', id: r.captions};
    return answer({plan: p});
  }
  const all = saved(), now = all.at(-1);
  const fail = (error) => answer({error}, 400);
  if ((url === '/save' || url === '/approve') && body.base !== now.version) return fail('a newer version was saved elsewhere; reload first');
  if (url === '/save') {
    for (const c of body.plan.clips) {
      const s = SAMPLE.sources[c.file];
      if (!s || !(c.start >= 0 && c.start < c.end && c.end <= s.length + 0.1)) return fail('a scene has an invalid trim');
    }
    all.push({...body.plan, version: now.version + 1, status: 'in review'});
  } else if (url === '/approve') {
    if (now.clips.some((c) => c.decision === 'maybe') || now.clips.every((c) => c.decision === 'drop')) return fail('resolve every Maybe and keep at least one scene');
    now.status = 'approved';
  } else {
    if (job?.running) return fail('a render is already running');
    if (url === '/render' && now.status !== 'approved') return fail('approve this version before the final render');
    record(url === '/draft' ? 'draft' : 'final', now.version);
    return answer(view());
  }
  localStorage.setItem(KEY, JSON.stringify(all.slice(-20)));
  return answer(view());
};

// Paints what the preview shows onto a canvas, so a recording reflects every edit.
function paint(g, k) {
  const screen = $('screen'), box = screen.getBoundingClientRect();
  g.fillStyle = '#01122a';
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
  const stage = $('stage'), media = !$('hold').hidden ? $('hold') : !$('video').hidden ? $('video') : $('photo');
  const m = new DOMMatrix(getComputedStyle(stage).transform === 'none' ? undefined : getComputedStyle(stage).transform);
  const [ox, oy] = getComputedStyle(stage).transformOrigin.split(' ').map(parseFloat);
  g.save();
  g.translate(ox * k, oy * k);
  g.transform(m.a, m.b, m.c, m.d, m.e * k, m.f * k);
  g.drawImage(media, -ox * k, -oy * k, g.canvas.width, g.canvas.height);
  g.restore();
  const visit = (el) => {
    if (el.hidden || el === stage || el.id === 'guides') return;
    const css = getComputedStyle(el), r = el.getBoundingClientRect();
    if (css.display === 'none' || css.opacity === '0') return;
    const x = (r.left - box.left) * k, y = (r.top - box.top) * k, w = r.width * k, h = r.height * k;
    g.globalAlpha = +css.opacity;
    if (css.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      g.fillStyle = css.backgroundColor;
      g.beginPath();
      g.roundRect(x, y, w, h, Math.min(h / 2, parseFloat(css.borderTopLeftRadius) * k || 0));
      g.fill();
    }
    if (el.tagName === 'IMG') g.drawImage(el, x, y, w, h);
    for (const node of el.childNodes) {
      if (node.nodeType === 1) { visit(node); continue; }
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      g.globalAlpha = +css.opacity;
      g.font = `${css.fontStyle} ${css.fontWeight} ${parseFloat(css.fontSize) * k}px ${css.fontFamily}`;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      // Draw word by word where the browser laid each one out, so wrapping matches.
      for (const part of node.textContent.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, part.index);
        range.setEnd(node, part.index + part[0].length);
        const at = range.getBoundingClientRect();
        const text = css.textTransform === 'uppercase' ? part[0].toUpperCase() : part[0];
        const tx = (at.left - box.left) * k, ty = (at.top + at.height / 2 - box.top) * k;
        g.lineWidth = 4;
        g.strokeStyle = 'rgba(1,18,42,.7)';
        if (css.textShadow !== 'none') g.strokeText(text, tx, ty, at.width * k);
        g.fillStyle = css.color;
        g.fillText(text, tx, ty, at.width * k);
      }
    }
    g.globalAlpha = 1;
  };
  [...screen.children].forEach(visit);
}

let audio, out;
const wired = new Set();
function wire(el) {
  if (wired.has(el)) return;
  wired.add(el);
  const source = audio.createMediaElementSource(el);
  source.connect(audio.destination);
  source.connect(out);
}

function record(kind, version) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    job = {running: false, draft: kind === 'draft', error: 'This browser cannot record video. Try desktop Chrome or Safari.', percent: 0, seconds: 0};
    state.render = job;
    return header();
  }
  const began = Date.now();
  job = {running: true, draft: kind === 'draft', error: null, percent: 0, stage: 'Recording the preview', seconds: 0};
  state.render = job;
  header();
  audio ??= new AudioContext();
  out ??= audio.createMediaStreamDestination();
  audio.resume();
  [$('video'), ...['music', ...new Set(plan.clips.flatMap((c) => (c.fx?.sfx || []).map((s) => s.kind)))].map(sound)].forEach(wire);
  const canvas = Object.assign(document.createElement('canvas'), {width: 540, height: 960});
  const g = canvas.getContext('2d');
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...out.stream.getAudioTracks()]);
  const type = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, {mimeType: type, videoBitsPerSecond: 3e6});
  const chunks = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.onstop = () => {
    files[kind + ':' + version] = new Blob(chunks, {type});
    job = {...job, running: false, percent: 100, error: chunks.length ? null : 'the browser recorded nothing'};
    state.render = job;
    state.files = view().files;
    header();
    say('The ' + kind + ' is ready to download.');
  };
  scrollTo(0, 0);
  seekTo(0);
  say('Recording the ' + kind + '. Keep this tab open and in view.');
  setTimeout(() => {
    setPlay(true);
    recorder.start(500);
    const frame = () => {
      try {
        paint(g, canvas.width / $('screen').clientWidth);
      } catch (e) {
        job = {...job, running: false, error: e.message};
        state.render = job;
        setPlay(false);
        header();
        return;
      }
      job.percent = Math.min(99, Math.round(pos / total() * 100));
      job.seconds = Math.round((Date.now() - began) / 1000);
      header();
      if (playing) requestAnimationFrame(frame);
      else recorder.stop();
    };
    requestAnimationFrame(frame);
  }, 400);
}

function demoDownload(kind) {
  const blob = files[kind + ':' + latest().version];
  if (!blob) return;
  const a = Object.assign(document.createElement('a'), {href: URL.createObjectURL(blob), download: `sample-${kind}-v${latest().version}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`});
  document.body.append(a);
  a.click();
  a.remove();
}

function demoReset() {
  if (!confirm('Reset the demo to its first version?')) return;
  Object.keys(localStorage).filter((k) => k === KEY || k.startsWith('mm:sample:')).forEach((k) => localStorage.removeItem(k));
  dirty = false;
  location.reload();
}
