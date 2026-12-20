// Executed inside the EPUB web view on both platforms. The player supplies only
// a fragment id and data, never book text or executable publisher content.
export const narrationCue = String.raw`(id, playing, config) => {
  const root = document.documentElement;
  const current = id && document.getElementById(id);
  const old = document.stSpoken;
  if (old && old !== current) {
    const adjacent = current && (old.nextElementSibling === current ||
      old.parentElement?.nextElementSibling === current.parentElement);
    if (adjacent && playing && config?.style === 'highlight' && old.animate &&
        matchMedia('(prefers-reduced-motion:no-preference)').matches) {
      old.animate([{backgroundColor:getComputedStyle(old).backgroundColor},
        {backgroundColor:'transparent'}], 90);
    }
    old.removeAttribute('data-st-speaking');
  }
  if (!current || !config || (config.style === 'none' && !(playing && config.focus))) {
    if (current) current.removeAttribute('data-st-speaking');
    root.removeAttribute('data-st-focus');
    document.stSpoken = null;
    return 0;
  }
  let sheet = document.stNarrationSheet;
  if (!sheet) {
    sheet = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
    sheet.setAttribute('data-st-narration', '');
    document.head.appendChild(sheet);
    document.stNarrationSheet = sheet;
  }
  const key = JSON.stringify(config);
  if (sheet.dataset.settings !== key) {
    const rgb = hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
    const fg = rgb(config.foreground), bg = rgb(config.background), ink = rgb(config.color);
    const blend = (a,b,t) => a.map((v,i) => Math.round(v + (b[i]-v)*t));
    const light = color => color.reduce((sum,byte,i) => {
      const c = byte/255;
      return sum + [0.2126,0.7152,0.0722][i]*(c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4);
    },0);
    const contrast = (a,b) => (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    const paper = light(bg), text = light(fg);
    let focus = config.focus;
    while (focus > 0 && contrast(light(blend(fg,bg,focus)),paper) < 4.5) focus = Math.max(0,focus-0.02);
    let alpha = config.intensity;
    while (alpha > 0 && contrast(text,light(blend(bg,ink,alpha))) < 4.5) alpha = Math.max(0,alpha-0.02);
    const rgbString = c => 'rgb('+c.join(',')+')';
    const accent = contrast(light(ink),paper) >= 3 ? ink : blend(ink,fg,.65);
    const decoration = config.style === 'underline'
      ? 'text-decoration: underline '+rgbString(accent)+' !important; text-underline-offset: .14em; text-decoration-thickness: .1em;'
      : config.style === 'highlight'
        ? 'background-color:rgba('+ink.join(',')+','+alpha+') !important; border-radius:.16em; -webkit-box-decoration-break:clone; box-decoration-break:clone; box-shadow:inset 0 -.055em rgba('+accent.join(',')+','+Math.min(.55,alpha*1.5)+');'
        : '';
    sheet.textContent =
      'html:root[data-st-focus] body :is(p,li,blockquote,span[id]):not(a *) { color:'+rgbString(blend(fg,bg,focus))+' !important; }' +
      'html:root[data-st-focus] body [data-st-speaking][id],html:root[data-st-focus] body [data-st-speaking][id] :not(a,a *) {color:'+rgbString(fg)+' !important;}' +
      'html body [data-st-speaking][id] {'+decoration+'}';
    sheet.dataset.settings = key;
  }
  root.toggleAttribute('data-st-focus', !!playing && config.focus > 0);
  if (current !== old) current.setAttribute('data-st-speaking','');
  document.stSpoken = current;

  // Measure only lines on this page, not the continuation in the next column.
  // The host lifts the painted page; Readium's viewport and locator never move.
  if (!(config.visibleHeight < 1) || !innerHeight) return 0;
  let top = innerHeight, bottom = 0;
  for (const line of current.getClientRects()) {
    if (line.right <= 0 || line.left >= innerWidth || line.bottom <= 0 || line.top >= innerHeight) continue;
    top = Math.min(top, line.top);
    bottom = Math.max(bottom, line.bottom);
  }
  return Math.max(0, Math.min(top / innerHeight, Math.min(1, bottom / innerHeight) - config.visibleHeight));
}`
