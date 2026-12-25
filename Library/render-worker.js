const R = require('./Render');
let aborted = false;
process.on('disconnect', () => process.exit(1));
process.on('message', async (m) => {
  if (m.type === 'abort') { aborted = true; return; }
  if (m.type !== 'job') return;
  const j = m.job;
  try {
    const lyricLines = R.buildLyricLines(j.words, j.start, j.end);
    const lines = R.buildLines(lyricLines, j.funcName, j.artists);
    const diags = R.buildDiagnostics(lines);
    await R.renderVideo({
      lines, diags, meta: j.meta, audioFile: j.audioFile, start: j.start, duration: j.duration,
      out: j.out, deadline: j.deadline, isAborted: () => aborted,
      onProgress: (p) => { try { process.send({ type: 'progress', p }); } catch (e) {} },
    });
    process.send({ type: 'done' }, () => process.exit(0));
  } catch (e) {
    console.error('[render] gagal:', e && e.message);
    process.send({ type: 'error', message: e.message, statusCode: e.statusCode || 500 }, () => process.exit(1));
  }
});
