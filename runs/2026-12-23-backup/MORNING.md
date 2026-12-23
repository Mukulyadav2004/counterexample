# Morning report

**4 bugs found. 0 fixed, proven and merged. 0 closed by one of those fixes. 0 for a human.**

Result: HALT. There are findings, and a human must read them.

## Your turn

1. Read the issue drafts in `drafts/`. File them upstream yourself if you agree. The crew files nothing there.

## Findings

| | Function | What goes wrong | Smallest input | Want | Got | Callers | Status |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| F-001 | SseDecoder | cutting the stream changes the events | ` {"adapter":"SseDecoder","label":"\\r\\n","cut":25,"payload":"event: permission.prompt\r\ndata\n\n"} ` | ` [{"event":"permission.prompt","data":""}] ` | ` [{"event":"permission.prompt\r","data":""}] ` | 6 | no fix yet |
| F-002 | extractJsonFromReply | more text in front changes the answer | ` {"piece":"{x} ","count":64,"tail":"{\"\":\"\"}"} ` | ` {"ok":true,"value":{"":""},"source":"span"} ` | ` {"ok":false,"error":"Expected property name or '}' in JSON at position 1 (line 1 column 2)"} ` | 6 | no fix yet |
| F-003 | extractStructuredOutput | more text in front changes the answer | ` {"piece":"{x} ","count":64,"tail":"{\"\":\"\"}"} ` | ` {"ok":true,"value":{"":""},"source":"span"} ` | ` {"ok":false,"error":"Expected property name or '}' in JSON at position 1 (line 1 column 2)"} ` | 3 | no fix yet |
| F-004 | supermemoryContainerToTenant | ordinary text makes it crash | ` {"piece":"a b\n","count":1,"tail":"}"} ` | ` "no TypeError or RangeError" ` | ` "TypeError: Supermemory containerTag must not contain control characters." ` | 0 | no fix yet |

## Merged fixes

None recorded.

## Rejected fixes

None recorded.

## Needs a human

None recorded.

## What was not tested

- 2,735 of 3,026 functions: checked for crashes only, because the answer does not come from the end of the text.
- 190 of 3,026 functions: not run, because the module does not load outside its own program.
- 30 of 3,026 functions: verification inconclusive.
- 295 longer checks on a single function: checked for crashes only, because the answer does not come from the end of the text.
- 8 longer checks on a single function: not run, because the module does not load outside its own program.
- 4 longer checks on a single function: verification inconclusive.

## Run facts

- Unattended for: 6 h 17 min
- Start: 2026-12-22T21:56:03.927+00:00
- End: 2026-12-23T04:14:00.982+00:00
- Log: 3,069 entries, longest gap 1 min
- Restarts: 0

