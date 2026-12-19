import { html } from '../html.js';

export const STATUS_LABEL = {
  up: 'Up', degraded: 'Slow', down: 'Down', maintenance: 'Maintenance', paused: 'Paused', pending: 'Waiting for first check',
};

export function pill(status) {
  return html`<span class="pill pill-${status}"><span class="dot" aria-hidden="true"></span>${STATUS_LABEL[status] ?? status}</span>`;
}

/**
 * The page frame. `ctx` has { csrf, section, assetVersion, flash, signedIn }.
 */
export function page(ctx, title, body, { head = '' } = {}) {
  const nav = [
    ['monitors', '/', 'Monitors'],
    ['maintenance', '/maintenance', 'Maintenance'],
    ['alerts', '/settings', 'Alerts and settings'],
  ];
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | upcheck</title>
<link rel="stylesheet" href="/static/app.css?v=${ctx.assetVersion}">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
${head}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${ctx.signedIn ? html`<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="/">${mark()}<span>upcheck</span></a>
    <nav class="nav" aria-label="Main">
      ${nav.map(([key, href, label]) => html`<a href="${href}"${key === ctx.section ? html` aria-current="page"` : ''}>${label}</a>`)}
      <a href="/status">Status page</a>
    </nav>
    <form method="post" action="/logout" class="logout"><input type="hidden" name="_csrf" value="${ctx.csrf}"><button type="submit" class="linkish">Log out</button></form>
  </div>
</header>` : ''}
<main id="main" class="wrap">
${ctx.flash ? html`<p class="flash ${ctx.flash.error ? 'flash-error' : 'flash-ok'}" role="${ctx.flash.error ? 'alert' : 'status'}">${ctx.flash.text}</p>` : ''}
${body}
</main>
${ctx.signedIn ? html`<script src="/static/live.js?v=${ctx.assetVersion}" defer></script>` : ''}
</body>
</html>`;
}

/** The mark: a pulse line rising through a ring. */
export function mark() {
  return html`<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" stroke-width="3"/><path d="M5 17h6l3-7 4 13 3-6h6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function csrfField(ctx) {
  return html`<input type="hidden" name="_csrf" value="${ctx.csrf}">`;
}
