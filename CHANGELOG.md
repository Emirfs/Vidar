# Changelog

## [0.17.0](https://github.com/Emirfs/Vidar/compare/v0.16.3...v0.17.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* wake checks, Vidar's own tools as an MCP server, and plan gates off until turned on ([#173](https://github.com/Emirfs/Vidar/issues/173))

### Features

* wake checks, Vidar's own tools as an MCP server, and plan gates off until turned on ([#173](https://github.com/Emirfs/Vidar/issues/173)) ([bb4e845](https://github.com/Emirfs/Vidar/commit/bb4e845de5700d963499e7b18d3e8bab7818b949))

## [0.16.3](https://github.com/Emirfs/Vidar/compare/v0.16.2...v0.16.3) (2026-12-21)


### Fixes

* **llm:** no configuration_update items on a ChatGPT sign-in ([#171](https://github.com/Emirfs/Vidar/issues/171)) ([f310394](https://github.com/Emirfs/Vidar/commit/f31039499c814a3b9ea0a95cc117ca35481f05ad))

## [0.16.2](https://github.com/Emirfs/Vidar/compare/v0.16.1...v0.16.2) (2026-12-21)


### Fixes

* **llm:** no prompt-cache controls on a ChatGPT sign-in ([#168](https://github.com/Emirfs/Vidar/issues/168)) ([85b8ce7](https://github.com/Emirfs/Vidar/commit/85b8ce78d0e86234650d2cdde05d168f416ef6b5))

## [0.16.1](https://github.com/Emirfs/Vidar/compare/v0.16.0...v0.16.1) (2026-12-21)


### Features

* keep the thinking level on top and pick it per message with auto (protocol 123) ([#163](https://github.com/Emirfs/Vidar/issues/163)) ([e78352e](https://github.com/Emirfs/Vidar/commit/e78352e51b2125026cbf79172411063e1ff9083f))


### Fixes

* **service:** wait for a locked database instead of stopping ([#166](https://github.com/Emirfs/Vidar/issues/166)) ([1599905](https://github.com/Emirfs/Vidar/commit/15999051cda99558fa296625c14318ab2a6cf72e))


### Faster

* **harness:** compact with the provider's own summary, and skip the summary's check when its terms pass ([#164](https://github.com/Emirfs/Vidar/issues/164)) ([e7e30e8](https://github.com/Emirfs/Vidar/commit/e7e30e8eb0ac103b09474e7ed2b13e7def22bf17))
* **harness:** helpers and the completion review read a cached prefix ([#161](https://github.com/Emirfs/Vidar/issues/161)) ([2686813](https://github.com/Emirfs/Vidar/commit/2686813d3e893967fd6dd4ee970c3d38c0080e53))
* **harness:** mount seldom used core tools as a group and slim the tool catalog ([#162](https://github.com/Emirfs/Vidar/issues/162)) ([da580c8](https://github.com/Emirfs/Vidar/commit/da580c882c951b048c2b37ce71f40b8caa9b576a))
* **harness:** start leading reads from the stream, eager tool input on Anthropic ([#160](https://github.com/Emirfs/Vidar/issues/160)) ([88d2c47](https://github.com/Emirfs/Vidar/commit/88d2c476c6dbadc8ef8495828e9e416bb00d8b41))

## [0.16.0](https://github.com/Emirfs/Vidar/compare/v0.15.0...v0.16.0) (2026-12-21)


### ⚠ BREAKING CHANGES

* cancel one tool call while it runs (protocol 122) ([#157](https://github.com/Emirfs/Vidar/issues/157))

### Features

* cancel one tool call while it runs (protocol 122) ([#157](https://github.com/Emirfs/Vidar/issues/157)) ([14ee955](https://github.com/Emirfs/Vidar/commit/14ee955d69ceea018750bdef19555de2cf286180))


### Faster

* **harness:** keep the system prompt and tools byte-identical for a whole conversation ([#158](https://github.com/Emirfs/Vidar/issues/158)) ([e34c72c](https://github.com/Emirfs/Vidar/commit/e34c72c32a2960ed2db2c387dc5bdae9387ca6fa))
* **harness:** prune stale tool results every call where the prompt cache allows ([#156](https://github.com/Emirfs/Vidar/issues/156)) ([ca4c433](https://github.com/Emirfs/Vidar/commit/ca4c4339f49caeae931dfe02b736c3c6bbec0222))
* **llm:** keep ChatGPT prompt cache from call to call ([#155](https://github.com/Emirfs/Vidar/issues/155)) ([2397742](https://github.com/Emirfs/Vidar/commit/239774267a5b315e0bc8d7647eb656a7f6dcbcdc))
* **llm:** per-call cache lifetime and tail breakpoints for Claude ([#154](https://github.com/Emirfs/Vidar/issues/154)) ([1d31c11](https://github.com/Emirfs/Vidar/commit/1d31c11e6c7bd0e76024f5cb652a5577afea413b))

## [0.15.0](https://github.com/Emirfs/Vidar/compare/v0.14.0...v0.15.0) (2026-12-21)


### ⚠ BREAKING CHANGES

* MCP servers as mounted tool groups of Vidar's agent (protocol 121) ([#139](https://github.com/Emirfs/Vidar/issues/139))
* **harness:** command rules: read-only commands run unasked, risky ones always ask (protocol 120) ([#141](https://github.com/Emirfs/Vidar/issues/141))
* fork a chat at one of its messages (protocol 119) ([#150](https://github.com/Emirfs/Vidar/issues/150))

### Features

* **desktop:** Home's summary in the sidebar, the right panel a viewer ([#143](https://github.com/Emirfs/Vidar/issues/143)) ([2fddda8](https://github.com/Emirfs/Vidar/commit/2fddda8697fe58d614f5274e3d51c430165acefe))
* fork a chat at one of its messages (protocol 119) ([#150](https://github.com/Emirfs/Vidar/issues/150)) ([6623313](https://github.com/Emirfs/Vidar/commit/6623313dcbf09d06675f07bb8509cf9292da8b57))
* **harness:** checkpoints see the shell's changes and survive a restart ([#147](https://github.com/Emirfs/Vidar/issues/147)) ([4fd42ba](https://github.com/Emirfs/Vidar/commit/4fd42ba6ee884d5aa3ff7b5b8066f087dafc311b))
* **harness:** code mode, a program whose every tool call goes through the loop ([#142](https://github.com/Emirfs/Vidar/issues/142)) ([191cbaa](https://github.com/Emirfs/Vidar/commit/191cbaad96df85b82d7b42423eee30316f034df3))
* **harness:** command rules: read-only commands run unasked, risky ones always ask (protocol 120) ([#141](https://github.com/Emirfs/Vidar/issues/141)) ([9b14962](https://github.com/Emirfs/Vidar/commit/9b149622ead3ac7bdd25e025e20ce1a64374d132))
* **llm:** OpenAI GPT-5.6+ prompt-cache controls and keep-warm ([#145](https://github.com/Emirfs/Vidar/issues/145)) ([6cbaf92](https://github.com/Emirfs/Vidar/commit/6cbaf9260c9db3759d01fce09ad4c17ec5a0612d))
* MCP servers as mounted tool groups of Vidar's agent (protocol 121) ([#139](https://github.com/Emirfs/Vidar/issues/139)) ([600d911](https://github.com/Emirfs/Vidar/commit/600d911c88fef7c2589a547f2afdbeb68a4524ca))

## [0.14.0](https://github.com/Emirfs/Vidar/compare/v0.13.3...v0.14.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* **harness:** model slots in the agent profile for helpers, summaries and the completion review (protocol 118) ([#144](https://github.com/Emirfs/Vidar/issues/144))
* step timing on usage and tool_result events (protocol 117) ([#137](https://github.com/Emirfs/Vidar/issues/137))

### Features

* **harness:** a decide() layer, asked in shadow at three points of the loop ([#148](https://github.com/Emirfs/Vidar/issues/148)) ([436a058](https://github.com/Emirfs/Vidar/commit/436a0583c014b9893448dbd3e1800ec43ecdda84))
* **harness:** an eval set and an A/B runner for the loop ([#138](https://github.com/Emirfs/Vidar/issues/138)) ([eec0190](https://github.com/Emirfs/Vidar/commit/eec01903e88ae2536c6778f66237a908aa496141))
* **harness:** file changes on independent files run side by side ([#146](https://github.com/Emirfs/Vidar/issues/146)) ([c3031f7](https://github.com/Emirfs/Vidar/commit/c3031f7737d4a3ed06d277d562e8c8fdd1b2a2b9))
* **harness:** model slots in the agent profile for helpers, summaries and the completion review (protocol 118) ([#144](https://github.com/Emirfs/Vidar/issues/144)) ([041e234](https://github.com/Emirfs/Vidar/commit/041e234af9456272f7650fe7fd2b4388e3c127bb))
* **harness:** prepare the summary in the background, and context_get for helpers ([#140](https://github.com/Emirfs/Vidar/issues/140)) ([f772957](https://github.com/Emirfs/Vidar/commit/f772957ebce0819655bab8ae45a45fe989fb49a1))
* **harness:** the owner's rules run in the loop: before and after a call, while the model writes, and for the files it touches ([#149](https://github.com/Emirfs/Vidar/issues/149)) ([3529750](https://github.com/Emirfs/Vidar/commit/3529750f2c5bb34919126a4b095640ec3fe658b8))
* step timing on usage and tool_result events (protocol 117) ([#137](https://github.com/Emirfs/Vidar/issues/137)) ([6599453](https://github.com/Emirfs/Vidar/commit/65994530589bd88f21d3225c8e04b2539299ed41))

## [0.13.3](https://github.com/Emirfs/Vidar/compare/v0.13.2...v0.13.3) (2026-12-17)


### Fixes

* **service:** an update sets uncommitted changes aside instead of stopping ([#135](https://github.com/Emirfs/Vidar/issues/135)) ([42b0321](https://github.com/Emirfs/Vidar/commit/42b03217e5222501090ead464588113239264a79))

## [0.13.2](https://github.com/Emirfs/Vidar/compare/v0.13.1...v0.13.2) (2026-12-17)


### Fixes

* **devices:** refuse a protocol card that does not fit, instead of saving one the list drops ([#133](https://github.com/Emirfs/Vidar/issues/133)) ([e4fe12b](https://github.com/Emirfs/Vidar/commit/e4fe12b6ff3c0c1c1e631df840422e67de215efa))

## [0.13.1](https://github.com/Emirfs/Vidar/compare/v0.13.0...v0.13.1) (2026-12-17)


### Fixes

* **desktop:** a box wears the same face as its bot ([#131](https://github.com/Emirfs/Vidar/issues/131)) ([fba56f8](https://github.com/Emirfs/Vidar/commit/fba56f8daefc50c37b7fd174dceff24b85bd6afb))

## [0.13.0](https://github.com/Emirfs/Vidar/compare/v0.12.3...v0.13.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* schedules keep one conversation, Health on Home, the Crisp look and new faces (protocol 116) ([#130](https://github.com/Emirfs/Vidar/issues/130))
* agents hand tasks to other joined computers and follow them by id ([#128](https://github.com/Emirfs/Vidar/issues/128))

### Features

* agents hand tasks to other joined computers and follow them by id ([#128](https://github.com/Emirfs/Vidar/issues/128)) ([17c33d5](https://github.com/Emirfs/Vidar/commit/17c33d5defcb3fb2091f1f4232d486ab2212c107))
* schedules keep one conversation, Health on Home, the Crisp look and new faces (protocol 116) ([#130](https://github.com/Emirfs/Vidar/issues/130)) ([eeae808](https://github.com/Emirfs/Vidar/commit/eeae8082f84c955e9a86946862e3d9bc3b4ea469))

## [0.12.3](https://github.com/Emirfs/Vidar/compare/v0.12.2...v0.12.3) (2026-12-17)


### Features

* **usage:** write Vidar's own calls as Pi sessions for tokscale ([#126](https://github.com/Emirfs/Vidar/issues/126)) ([f215bc5](https://github.com/Emirfs/Vidar/commit/f215bc5068a4032edd27b6d1cb16ff4d03a1e1fd))

## [0.12.2](https://github.com/Emirfs/Vidar/compare/v0.12.1...v0.12.2) (2026-12-17)


### Fixes

* **remote:** build the phone's web app again after an update ([#124](https://github.com/Emirfs/Vidar/issues/124)) ([f1cf25b](https://github.com/Emirfs/Vidar/commit/f1cf25b3a10520329ae20edcc05db0aebb0fbf1c))

## [0.12.1](https://github.com/Emirfs/Vidar/compare/v0.12.0...v0.12.1) (2026-12-16)


### Fixes

* **usage:** show ChatGPT logins whose plan limits cannot be read ([#122](https://github.com/Emirfs/Vidar/issues/122)) ([e954aa2](https://github.com/Emirfs/Vidar/commit/e954aa2f57bb3bebd816d06acc59f82087ed1152))

## [0.12.0](https://github.com/Emirfs/Vidar/compare/v0.11.0...v0.12.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* the retro learns from the owner's use ([#118](https://github.com/Emirfs/Vidar/issues/118))

### Features

* **llm:** add GPT-6.3 Astra ([#119](https://github.com/Emirfs/Vidar/issues/119)) ([09d28c1](https://github.com/Emirfs/Vidar/commit/09d28c18cffee664a03493dd2ec519bb8878d725))
* **llm:** offer the models providers add after the catalog ([#120](https://github.com/Emirfs/Vidar/issues/120)) ([d31ad2f](https://github.com/Emirfs/Vidar/commit/d31ad2ff8f02f11db5612f048ef21b22bcd9e9e3))
* the retro learns from the owner's use ([#118](https://github.com/Emirfs/Vidar/issues/118)) ([f8b0345](https://github.com/Emirfs/Vidar/commit/f8b03455b01d02e67a2357aa66959a0f15ed1750))

## [0.11.0](https://github.com/Emirfs/Vidar/compare/v0.10.0...v0.11.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* start fresh: distil everything into memory, then clear the chats ([#115](https://github.com/Emirfs/Vidar/issues/115))

### Features

* start fresh: distil everything into memory, then clear the chats ([#115](https://github.com/Emirfs/Vidar/issues/115)) ([eac78a1](https://github.com/Emirfs/Vidar/commit/eac78a16a435097a27ccf66d5c2dcae162e30359))


### Fixes

* **crew:** a bot woken by GitHub no longer blanks the app ([#117](https://github.com/Emirfs/Vidar/issues/117)) ([81ddb65](https://github.com/Emirfs/Vidar/commit/81ddb6501ffe3196028bed098f3e465bef11fcd8))

## [0.10.0](https://github.com/Emirfs/Vidar/compare/v0.9.0...v0.10.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* show which bots recalled each memory card ([#114](https://github.com/Emirfs/Vidar/issues/114))

### Features

* show which bots recalled each memory card ([#114](https://github.com/Emirfs/Vidar/issues/114)) ([4a1a001](https://github.com/Emirfs/Vidar/commit/4a1a0017da17271e1f246e667d2b6c9bc6d97f54))


### Fixes

* **service:** answer a malformed request's id with a failed ack ([#111](https://github.com/Emirfs/Vidar/issues/111)) ([77f3a29](https://github.com/Emirfs/Vidar/commit/77f3a29abcbd52304f060e51921320733fce8c46))
* **service:** never let a rewritten bun.lock block an update ([#112](https://github.com/Emirfs/Vidar/issues/112)) ([8cdedf6](https://github.com/Emirfs/Vidar/commit/8cdedf61c25b0888ebd5691e472534093c618e90))

## [0.9.0](https://github.com/Emirfs/Vidar/compare/v0.8.0...v0.9.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* notes and memory in one notes app with a live-preview Markdown editor ([#108](https://github.com/Emirfs/Vidar/issues/108))
* the Usage page shows each plan's week by bot, at the recent pace (protocol 108, schema 62) ([#107](https://github.com/Emirfs/Vidar/issues/107))
* the Crew page (Ekip) replaces the bots, the agent map and the agents' conversations ([#106](https://github.com/Emirfs/Vidar/issues/106))
* the Boxes place becomes a board with box faces and a 14-day history strip (protocol 104) ([#105](https://github.com/Emirfs/Vidar/issues/105))
* the GitHub page is a board of pull requests on a five-stage track ([#103](https://github.com/Emirfs/Vidar/issues/103))

### Features

* notes and memory in one notes app with a live-preview Markdown editor ([#108](https://github.com/Emirfs/Vidar/issues/108)) ([afd43ad](https://github.com/Emirfs/Vidar/commit/afd43ad1bfa6694ed7c1e63ea0e9c08b83fd5a3f))
* the Boxes place becomes a board with box faces and a 14-day history strip (protocol 104) ([#105](https://github.com/Emirfs/Vidar/issues/105)) ([6cc3e3b](https://github.com/Emirfs/Vidar/commit/6cc3e3b923d4327469b006dd554f65d04c075c58))
* the Crew page (Ekip) replaces the bots, the agent map and the agents' conversations ([#106](https://github.com/Emirfs/Vidar/issues/106)) ([9013086](https://github.com/Emirfs/Vidar/commit/90130860e137922f9c21fbdebbbb646370904851))
* the GitHub page is a board of pull requests on a five-stage track ([#103](https://github.com/Emirfs/Vidar/issues/103)) ([d68c830](https://github.com/Emirfs/Vidar/commit/d68c830960235bd618af8f3268e93a525fd09bef))
* the Usage page shows each plan's week by bot, at the recent pace (protocol 108, schema 62) ([#107](https://github.com/Emirfs/Vidar/issues/107)) ([a0968f1](https://github.com/Emirfs/Vidar/commit/a0968f1a7c3df3b399a66998f290621860d95387))


### Fixes

* **desktop:** a lone page that heads itself drops the pane header ([#110](https://github.com/Emirfs/Vidar/issues/110)) ([f9e4111](https://github.com/Emirfs/Vidar/commit/f9e4111daefb98d30bda05aced2e68fd523a64ed))
* **test:** viewer and look-only sockets ask ledger_query in its new shape ([#109](https://github.com/Emirfs/Vidar/issues/109)) ([c4f1c91](https://github.com/Emirfs/Vidar/commit/c4f1c91f1bf1dd06230afa64ba6032ee30ffe5ff))

## [0.8.0](https://github.com/Emirfs/Vidar/compare/v0.7.0...v0.8.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* Claude Code sessions become memory cards instead of chats ([#102](https://github.com/Emirfs/Vidar/issues/102))
* real plan limits from the usage endpoint, readable usage bars, early token totals repaired (protocol 102, schema 60) ([#101](https://github.com/Emirfs/Vidar/issues/101))
* agents write to Jira without asking, each write logged with an undo ([#99](https://github.com/Emirfs/Vidar/issues/99))

### Features

* agents write to Jira without asking, each write logged with an undo ([#99](https://github.com/Emirfs/Vidar/issues/99)) ([ed910a1](https://github.com/Emirfs/Vidar/commit/ed910a1460a358f0c1f7f72a615ec7adff6c18cd))
* Claude Code sessions become memory cards instead of chats ([#102](https://github.com/Emirfs/Vidar/issues/102)) ([4a5f8ac](https://github.com/Emirfs/Vidar/commit/4a5f8acd351112855c6d2006010ae77f2f5c8a5f))


### Fixes

* **desktop:** Home opens its board, Memory and GitHub are places again, and a pane goes back ([#98](https://github.com/Emirfs/Vidar/issues/98)) ([b919195](https://github.com/Emirfs/Vidar/commit/b919195d4d296199f350bc759c67aafa01bee8fc))
* real plan limits from the usage endpoint, readable usage bars, early token totals repaired (protocol 102, schema 60) ([#101](https://github.com/Emirfs/Vidar/issues/101)) ([efe7af1](https://github.com/Emirfs/Vidar/commit/efe7af1b76ebb194c6c35e603fb8a937655dc585))

## [0.7.0](https://github.com/Emirfs/Vidar/compare/v0.6.0...v0.7.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* **desktop:** a rail and list sidebar, a tab strip of chats and a right panel with Home ([#96](https://github.com/Emirfs/Vidar/issues/96))
* **desktop:** one-row composer with attachments, @ and / lists ([#95](https://github.com/Emirfs/Vidar/issues/95))
* fold each agent turn in the thread, with thinking time and line counts ([#94](https://github.com/Emirfs/Vidar/issues/94))
* Home cards in three lanes with each conversation's live turn ([#93](https://github.com/Emirfs/Vidar/issues/93))
* **desktop:** the glass look with a Look panel ([#92](https://github.com/Emirfs/Vidar/issues/92))

### Features

* **desktop:** a rail and list sidebar, a tab strip of chats and a right panel with Home ([#96](https://github.com/Emirfs/Vidar/issues/96)) ([00ce62d](https://github.com/Emirfs/Vidar/commit/00ce62d7b009ff3634f18c6f8f86fa04eec8e151))
* **desktop:** faces that blink, glance and smile ([#90](https://github.com/Emirfs/Vidar/issues/90)) ([d2338cb](https://github.com/Emirfs/Vidar/commit/d2338cbf87576ea2bfa612798bdb446a53f0148d))
* **desktop:** one-row composer with attachments, @ and / lists ([#95](https://github.com/Emirfs/Vidar/issues/95)) ([8b19534](https://github.com/Emirfs/Vidar/commit/8b19534db077cae5ecee9d53206b1dfa5087e12a))
* **desktop:** the focused chat's changes, document and plan as tabs in the right panel ([#97](https://github.com/Emirfs/Vidar/issues/97)) ([f03b2f4](https://github.com/Emirfs/Vidar/commit/f03b2f46989ad0d9d4336253a8b41976b0bfa1e5))
* **desktop:** the glass look with a Look panel ([#92](https://github.com/Emirfs/Vidar/issues/92)) ([8b5c02d](https://github.com/Emirfs/Vidar/commit/8b5c02dfc4950e5e60a1bad8ebf05c7ba0f6d6de))
* fold each agent turn in the thread, with thinking time and line counts ([#94](https://github.com/Emirfs/Vidar/issues/94)) ([7522907](https://github.com/Emirfs/Vidar/commit/7522907d341997283cba49c6533b1961ace5cdbf))
* Home cards in three lanes with each conversation's live turn ([#93](https://github.com/Emirfs/Vidar/issues/93)) ([4e43818](https://github.com/Emirfs/Vidar/commit/4e43818cc657f77673362a8c96627f5d96a74445))

## [0.6.0](https://github.com/Emirfs/Vidar/compare/v0.5.0...v0.6.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* **notebook:** search whole note texts and keep drafts across closing ([#88](https://github.com/Emirfs/Vidar/issues/88))

### Features

* **notebook:** search whole note texts and keep drafts across closing ([#88](https://github.com/Emirfs/Vidar/issues/88)) ([b786d76](https://github.com/Emirfs/Vidar/commit/b786d767d487e045a4536fa6f9a1890c9c17a0be))


### Fixes

* **service:** a self-update says git's own error instead of calling it unmerged commits ([#84](https://github.com/Emirfs/Vidar/issues/84)) ([4cb57ce](https://github.com/Emirfs/Vidar/commit/4cb57ce97e55b0f2ce7d44e37ab6a61c84d0031b))
* **service:** timestamp the service log and write one line per failed turn ([#87](https://github.com/Emirfs/Vidar/issues/87)) ([42f6ced](https://github.com/Emirfs/Vidar/commit/42f6cedb820c03c63ab1f8dd58d0ad67808a1972))


### Faster

* **desktop:** a streaming answer redraws only itself ([#89](https://github.com/Emirfs/Vidar/issues/89)) ([5e68a83](https://github.com/Emirfs/Vidar/commit/5e68a83dabc8a13b1230d51f9b6f4b6f36ab2787))

## [0.5.0](https://github.com/Emirfs/Vidar/compare/v0.4.0...v0.5.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* the simple shell: Home, a plainer sidebar, five pages gone ([#83](https://github.com/Emirfs/Vidar/issues/83))
* My pull requests: the owner's pull requests on their way to the installed app ([#82](https://github.com/Emirfs/Vidar/issues/82))

### Features

* **desktop:** Usage page with plan-limit forecasts ([#80](https://github.com/Emirfs/Vidar/issues/80)) ([acc4e6d](https://github.com/Emirfs/Vidar/commit/acc4e6d1227a0f412569694c520fffb0450000ca))
* My pull requests: the owner's pull requests on their way to the installed app ([#82](https://github.com/Emirfs/Vidar/issues/82)) ([f96d7e1](https://github.com/Emirfs/Vidar/commit/f96d7e1ee347f832d57d990a3943ed549928d839))
* the simple shell: Home, a plainer sidebar, five pages gone ([#83](https://github.com/Emirfs/Vidar/issues/83)) ([2d9313e](https://github.com/Emirfs/Vidar/commit/2d9313e23ebde412e62d1b3dfcf1364780986b0b))

## [0.4.0](https://github.com/Emirfs/Vidar/compare/v0.3.1...v0.4.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* the Jira page shows Jira's own board: its columns, the active sprint, the backlog apart ([#77](https://github.com/Emirfs/Vidar/issues/77))
* the task board without Jira, bulk delete, and no intro paragraphs ([#76](https://github.com/Emirfs/Vidar/issues/76))

### Features

* the Jira page shows Jira's own board: its columns, the active sprint, the backlog apart ([#77](https://github.com/Emirfs/Vidar/issues/77)) ([942af52](https://github.com/Emirfs/Vidar/commit/942af52bf45f9cbfd40c00cfb19a175dda0a39e9))
* the task board without Jira, bulk delete, and no intro paragraphs ([#76](https://github.com/Emirfs/Vidar/issues/76)) ([85f1322](https://github.com/Emirfs/Vidar/commit/85f1322f68325da2761fdfdda1d49803a997f4ff))


### Fixes

* **desktop:** the version at the bottom right checks for and installs updates, every 5 minutes ([#75](https://github.com/Emirfs/Vidar/issues/75)) ([0de170a](https://github.com/Emirfs/Vidar/commit/0de170addbf42f75604d9501adc0c65d4452494d))

## [0.3.1](https://github.com/Emirfs/Vidar/compare/v0.3.0...v0.3.1) (2026-12-15)


### Features

* **desktop:** a grouped sidebar, monospace only for bytes and code, and plainer Turkish ([#71](https://github.com/Emirfs/Vidar/issues/71)) ([39bfd00](https://github.com/Emirfs/Vidar/commit/39bfd00c791b0700cba1efdb0bd02f20eedbaae6))


### Fixes

* **service:** a self-update starts its successor even when cmd holds service.log ([#72](https://github.com/Emirfs/Vidar/issues/72)) ([14f6d50](https://github.com/Emirfs/Vidar/commit/14f6d50fa700fe4200da4865f3cc2842a9e4a9b9))
* **today:** the day's prompts leave out the blocks apps wrap around the owner's words ([#73](https://github.com/Emirfs/Vidar/issues/73)) ([47bb13f](https://github.com/Emirfs/Vidar/commit/47bb13f2de4651954bd811ef518313165bbbdd25))

## [0.3.0](https://github.com/Emirfs/Vidar/compare/v0.2.1...v0.3.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* a Today page with the day's timeline and a summary written by the lead ([#69](https://github.com/Emirfs/Vidar/issues/69))
* agents write to each other by name, with delivery states, a loop guard and a conversations page ([#70](https://github.com/Emirfs/Vidar/issues/70))
* a Jira board with Jira's own columns, and issues handed to agents with a brief ([#68](https://github.com/Emirfs/Vidar/issues/68))
* the box screen: a status line, sections, work done and both protocol card shapes ([#67](https://github.com/Emirfs/Vidar/issues/67))

### Features

* a Jira board with Jira's own columns, and issues handed to agents with a brief ([#68](https://github.com/Emirfs/Vidar/issues/68)) ([56c5201](https://github.com/Emirfs/Vidar/commit/56c52012099dbb560e2bd24c961546830bf14bed))
* a Today page with the day's timeline and a summary written by the lead ([#69](https://github.com/Emirfs/Vidar/issues/69)) ([799e1fc](https://github.com/Emirfs/Vidar/commit/799e1fc76a4a82aede313986417c2e33aba0fac9))
* agents write to each other by name, with delivery states, a loop guard and a conversations page ([#70](https://github.com/Emirfs/Vidar/issues/70)) ([1e09427](https://github.com/Emirfs/Vidar/commit/1e0942743fea60613c99237e7838c29e46253786))
* **desktop:** the app's version in the status bar, and hourly update checks ([#63](https://github.com/Emirfs/Vidar/issues/63)) ([9acb6f7](https://github.com/Emirfs/Vidar/commit/9acb6f77555b01a2658d2a479277604d8524a345))
* the box screen: a status line, sections, work done and both protocol card shapes ([#67](https://github.com/Emirfs/Vidar/issues/67)) ([c15d03a](https://github.com/Emirfs/Vidar/commit/c15d03a7f880e0cc93c54f78151564b8f802e67f))

## [0.2.1](https://github.com/Emirfs/Vidar/compare/v0.2.0...v0.2.1) (2026-12-11)


### Fixes

* **release:** build the installer after a release, and rebuild one by tag ([#61](https://github.com/Emirfs/Vidar/issues/61)) ([2c5ec60](https://github.com/Emirfs/Vidar/commit/2c5ec60308bf54f14d28b3bb2c86957e830b8d25))

## [0.2.0](https://github.com/Emirfs/Vidar/compare/v0.1.0...v0.2.0) (2026-12-10)


### ⚠ BREAKING CHANGES

* releases on GitHub and an app that updates itself ([#59](https://github.com/Emirfs/Vidar/issues/59))

### Features

* releases on GitHub and an app that updates itself ([#59](https://github.com/Emirfs/Vidar/issues/59)) ([964a947](https://github.com/Emirfs/Vidar/commit/964a947e8bd6da7d3d97f4cb61565a2bb5a8b907))
