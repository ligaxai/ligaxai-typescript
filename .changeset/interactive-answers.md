---
'@ligaxai/sdk': minor
---

Interactive answers (spec 0.8.0): a typed `ui` run option (`RunUiOptions`), set on your server with
`createRunRoute({ ui })` / `createRunProxy({ ui })` or on the direct transport; `runs.getUiState`
and `runs.saveUiState` keep a view's changes on its run. ` ```ligax-ui ` views pass through
untouched. Profiles report `interactive_answers`.
