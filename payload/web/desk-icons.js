/* SPDX-License-Identifier: AGPL-3.0-only · Kinbo workbench geometry */
(() => {
  'use strict';
  const paths = {
    grid: 'M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM15 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1ZM15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z',
    tasks: 'M9 5h12M9 12h12M9 19h12M2 5l1.3 1.3L6 3.4M2 12l1.3 1.3L6 10M2 19l1.3 1.3L6 17',
    folder: 'M2 6a2 2 0 0 1 2-2h5l2.5 3H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20',
    read: 'M12 6c-2-2-6-2.4-10-1.4v14C6 17.5 10 18 12 20c2-2 6-2.5 10-1.4v-14C18 3.6 14 4 12 6Zm0 0v14M5.5 9l3 .3m7 0 3-.3',
    chat: 'M21 14a4.5 4.5 0 0 1-4.5 4.5H11L5 22l1-4a5 5 0 0 1-3-4.5v-6A4.5 4.5 0 0 1 7.5 3h9A4.5 4.5 0 0 1 21 7.5ZM8 9h8m-8 4h5',
    layers: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5',
    sliders: 'M3 5h3m4 0h11M3 12h11m4 0h3M3 19h5m4 0h9M6 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm-6 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
    help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 5.1 2.1c-1 .8-2.1 1-2.1 2.9m0 3h.01',
    menu: 'M3 5h18M3 12h18M3 19h18',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2.2 5.3L21 21',
    x: 'M6 6l12 12M6 18 18 6', right: 'm9 5 7 7-7 7', left: 'm15 5-7 7 7 7',
    arrow: 'M4 12h16m-6-6 6 6-6 6', external: 'M14 4h6v6M10 14 20 4M9 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4',
    bell: 'M18 9a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17C20.5 15 18 15 18 9M10 21h4',
    mute: 'M8.9 3.9A6 6 0 0 1 18 9c0 2 .2 3 .7 4.1M6.1 7.7C6 8.3 6 9 6 9c0 6-2.5 6-2.5 8h13.3M10 21h4M3 3l18 18',
    sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4',
    moon: 'M20.5 14.3A9 9 0 0 1 9.7 3.5 9 9 0 1 0 20.5 14.3Z',
    monitor: 'M3 4h18v13H3ZM8 21h8m-4-4v4',
    upload: 'M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
    download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    shield: 'M12 2 4 5v6q0 8 8 11 8-3 8-11V5Zm-3.5 9.5 2.5 2.6 4.7-5',
    languages: 'M2 5h12M8 2v3m4 0c0 5-4 10-9 12M4.5 9c1 2.6 3.1 4.8 6.5 6M12 21l4.5-12h1L22 21m-8.5-4h7',
    document: 'M7 2h7l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm7 0v5h5M9 12h6m-6 4h5',
    refresh: 'M20.7 8A9 9 0 0 0 5 6l-2 3m0-5v5h5m-4.7 7A9 9 0 0 0 19 18l2-3m0 5v-5h-5',
    check: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7.5 12l3 3 6-6',
    alert: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v6m0 4h.01',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6l4 2',
    terminal: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 9l3 3-3 3m6 0h4',
    trash: 'M3 6h18m-12 0V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7',
    play: 'M7 4v16l13-8Z',
    preview: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    link: 'm10 14 4-4m-6 1-3 3a4.25 4.25 0 0 0 6 6l3-3m2-4 3-3a4.25 4.25 0 0 0-6-6l-3 3',
  };
  const ns = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
    svg.setAttribute('class','icon'); svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
    path.setAttribute('d', paths[name] || paths.document); svg.append(path); return svg;
  }

  // A family of level curves joins two pages. The glyphs below are all static
  // drawing commands. File and model names only ever enter the UI as text.
  const curves = Array.from({length: 25}, (_, n) =>
    `<path d="M-15 ${210+n*5} C 85 ${210+n*4} 68 ${86+n*7} 176 ${82+n*5} S 322 ${94+n*6} 372 ${-45+n*8}"/>`).join('');
  const lines = (x,y,width,n,spacing=5) => Array.from({length:n},(_,i)=>
    `<path d="M${x} ${y+spacing*i}h${Math.round(width*(i===n-1?.63:1-((i*13)%5)*.026))}"/>`).join('');
  document.getElementById('paperArtwork').innerHTML = `<svg viewBox="0 0 350 250" preserveAspectRatio="xMaxYMid meet" fill="none">
    <defs><linearGradient id="fadeContour"><stop stop-color="white" stop-opacity="0"/><stop offset=".35" stop-color="white"/></linearGradient><mask id="contourMask"><path fill="url(#fadeContour)" d="M0 0h350v250H0z"/></mask></defs>
    <g stroke="var(--hatch)" fill="none" stroke-width=".85" mask="url(#contourMask)">${curves}</g>
    <g transform="rotate(14 214 130)">
      <rect x="151" y="48" width="127" height="168" rx="4" fill="#a2cbc0" stroke="#76ab9e"/>
      <path d="M277 73h7v31h-7" fill="#489386"/>
      <rect x="147" y="44" width="129" height="169" rx="4" fill="#d5eae3" stroke="#85b4a8"/>
      <path d="M159 57h105m-105 6h85" stroke="#89b6a9" stroke-width="2"/>
      <g stroke="#a4c9be" stroke-width="2">${lines(160,76,105,22,5.5)}</g>
    </g>
    <g class="sheet"><g transform="rotate(-10 162 127)">
      <rect x="105" y="36" width="136" height="180" rx="4" fill="#b8d9ce" stroke="#7eb19e"/>
      <rect x="101" y="32" width="136" height="180" rx="4" fill="#fffefa" stroke="#609486" stroke-width="1.15"/>
      <path d="M114 47h27m61 0h21" stroke="#72978d" stroke-width="1.7"/>
      <path d="M114 54h108" stroke="#b0c8bd"/>
      <path d="M114 65h99m-99 7h74" stroke="#2d6f65" stroke-width="4.3"/>
      <g stroke="#bbcec6" stroke-width="2.2">${lines(114,84,110,3)}${lines(114,111,49,8)}${lines(114,158,49,8)}${lines(173,158,51,8)}</g>
      <path d="M113 123.5h44m-44 5h28" stroke="#ffd882" stroke-width="4.3" opacity=".82"/>
      <path d="M114 124h43m-43 5h27" stroke="#998558" stroke-width="1.55"/>
      <path d="M114 104h31m-31 49h22" stroke="#6e998c" stroke-width="2.8"/>
      <path d="M173 108v39h52M173 119h52m-52 13h52" stroke="#bfd4cb"/>
      <path d="M174 140c12-5 14-25 24-22s12 19 25-8v36h-49Z" fill="#a1d7c6"/>
      <path d="M174 140c12-5 14-25 24-22s12 19 25-8" stroke="#197866" stroke-width="1.7"/>
      <path d="M175 115c14 20 25 14 36 18l12 6" stroke="#db904c" stroke-width="1.6"/>
      <path d="M173 153h29" stroke="#92b2a7" stroke-width="2"/>
      <path d="M211 31h13v29l-6.5-5-6.5 5Z" fill="#ebae58"/>
      <path d="M161 201h17" stroke="#96b8ac" stroke-width="1.5"/>
    </g></g>
  </svg>`;

  function diagram(type) {
    const small = {
      skip: '<path d="M12 12h24m-24 5h20m-20 5h24m-24 5h15" stroke-width="2"/><path d="M12 33h24" stroke-dasharray="3 3"/><path d="M12 38h22m-22 5h14" opacity=".45"/>',
      columns: '<path d="M12 13h23m-23 4h17" stroke-width="2.5"/><path d="M12 24h10m-10 4h10m-10 4h10m-10 4h10m-10 4h7m7-16h9m-9 4h9m-9 4h9m-9 4h9m-9 4h7"/>',
      math: '<path d="M11 13h23m-23 5h16m-16 19h23m-23 5h14" opacity=".55"/><path d="M10 29h3l3 4 3-10h16m-13 4 5 5m0-5-5 5m8-7 1-1 2 1-3 3h3" stroke-width="1.8" stroke-linejoin="round"/>',
    };
    if (small[type]) return `<svg viewBox="0 0 46 55" aria-hidden="true" fill="none" stroke="currentColor"><rect x="4.5" y="3.5" width="37" height="48" rx="4" fill="var(--soft)" stroke="var(--hatch)"/>${small[type]}</svg>`;
    const right = type==='chat' ? '<path d="M51 15h37v29H68l-10 7v-7h-7Z" fill="var(--soft)" stroke="currentColor"/><path d="M58 25h22m-22 5h15m-15 5h19" stroke-width="1.8"/>' :
      '<rect x="48" y="13" width="39" height="53" rx="4" fill="var(--soft)" stroke="var(--hatch)"/><path d="M55 24h24M55 31h24m-24 5h20m-20 5h22m-22 5h13m-13 7h23" stroke-width="1.6"/><path d="M31 42h22m-6-6 6 6-6 6" stroke-width="2.5" fill="var(--paper)"/>';
    return `<svg viewBox="0 0 94 78" aria-hidden="true" stroke="currentColor" fill="none" stroke-linejoin="round"><rect x="6" y="6" width="54" height="65" rx="4" fill="var(--paper)" stroke="var(--hatch)"/><path d="M14 17h34m-34 5h23" stroke-width="2.5"/><g opacity=".52" stroke-width="1.8">${lines(14,30,30,7)}</g>${right}</svg>`;
  }
  function layout(columns, math, skip) {
    const page = (x, translated) => `<g transform="translate(${x} 6)">
      <rect width="104" height="140" rx="4" fill="var(--paper)" stroke="var(--rim)"/>
      <path d="M11 15h78m-78 6h51" stroke-width="3" stroke="currentColor"/>
      <g stroke="${translated?'currentColor':'var(--muted)'}" stroke-width="2" opacity=".6">
        ${columns ? lines(11,31,37,12)+lines(55,31,37,12) : lines(11,31,82,12)}
        ${lines(11,111,82,4)}
      </g>
      ${skip?'<path d="M8 105h88" stroke="var(--warn)" stroke-dasharray="4 3"/>':''}
      ${math?'<rect x="20" y="47" width="64" height="22" fill="var(--feature)"/><text x="52" y="62" text-anchor="middle" fill="currentColor" font-family="Cambria Math,serif" font-size="13">E = mc²</text>':''}
      </g>`;
    document.getElementById('layoutPreview').innerHTML = `<svg viewBox="0 0 236 153">${page(6,false)}${page(126,true)}</svg>`;
  }
  for (const element of document.querySelectorAll('[data-icon]')) element.prepend(icon(element.dataset.icon));
  for (const element of document.querySelectorAll('[data-diagram]')) element.innerHTML = diagram(element.dataset.diagram);
  window.KinboIcons = { icon, layout, diagram };
})();
