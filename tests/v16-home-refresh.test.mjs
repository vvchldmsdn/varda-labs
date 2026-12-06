import assert from "node:assert/strict";
import { it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

it("both home stone indicators follow one collection receipt, including delayed and partial outcomes", async () => {
  let calls = 0;
  let live;
  const [ui] = await importUiWithPorts(["src/components/cairn-v2/v16-refresh.tsx"], {
    "@/components/cairn-v2/beta-dialog": { BetaDialog: () => null },
    "@/components/home/portfolio-refresh-button": {
      usePortfolioQuoteRefresh: () => { calls++; return live; },
      progressLabel: value => [value],
      syncLabel: value => value,
    },
  });
  const render = (enabled = true) => renderToStaticMarkup(React.createElement(
    ui.V16QuoteProvider, { enabled, asOf: null },
    React.createElement(ui.V16QuoteButton), React.createElement(ui.V16RefreshStones),
    React.createElement(ui.V16WealthRefresh),
  ));

  const readOnly = render(false);
  assert.equal(calls, 0);
  assert.match(readOnly, /disabled/);
  assert.match(readOnly, /시세 갱신 미연결/);

  live = { busy:true, pending:true, displayState:"syncing" };
  const syncing = render();
  assert.equal(calls, 1);
  assert.equal((syncing.match(/data-motion="stack"/g) ?? []).length, 2);
  assert.match(syncing, /aria-busy="true"/);
  assert.match(syncing, /disabled/);

  live = { busy:true, pending:true, providerWaiting:true, displayState:"queued" };
  const delayed = render();
  assert.doesNotMatch(delayed, /data-motion="stack"/);
  assert.match(delayed, /공급자 재시도 대기/);

  for (const displayState of ["partial", "error"]) {
    live = { busy:false, pending:false, displayState };
    const terminal = render();
    assert.doesNotMatch(terminal, /data-motion=|disabled/);
    assert.match(terminal, new RegExp(displayState));
  }
  live = { busy:false, pending:false, displayState:"fresh", confirmed:true, showCheck:true };
  assert.equal((render().match(/data-motion="settle"/g) ?? []).length, 2);
});
