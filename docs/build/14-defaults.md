# Step 14-defaults

Built by Tirion with chatgpt gpt-6.2-sol, session sess_088ced6c181a1a66. Prompt: docs/build/prompts/14-defaults.md

Changed only `src/crew.ts`. `openCrew` now uses the named `defaultDuties` constant. Omitting `duties` still enables hunting and disables clean-up; explicit duties are unchanged. No tests were modified, and no suppression was added.

`npm run typecheck` passed, and all 16 tests in the two requested test files passed.
