# Notices

Quiet Notes is a third-party, personal reading extension. It is not a Tencent,
WeRead, Microsoft, or Visual Studio Code product.

The web-reader compatibility algorithms in src/protocol.ts (ID encoding,
request signing, shard validation and de-obfuscation) and the login flow in
src/weread.ts were adapted with reference to the following AGPL-3.0 projects:

- finlater/weread.koplugin — https://github.com/finlater/weread.koplugin
- dororo42/weread_K4.koplugin — https://github.com/dororo42/weread_K4.koplugin

Original authors/contributors retain their copyrights. The adaptation to
TypeScript, the local VS Code extension, the reader state machine and preview
were made for Quiet Notes on 2026-12-07. Quiet Notes is distributed under
AGPL-3.0-only; the full license is in LICENSE. Source is included in the
accompanying source archive and the working project.

The official WeRead API documentation used for interoperability is maintained
at https://github.com/Tencent/WeChatReading. No books, account credentials, or
user reading data from those projects are included.

The chapter-word-count weighted progress concept added in 0.2.1 was checked
against dororo42/weread_K4.koplugin, commit
bfab5643c827981b59780c703d87ba9d6e45f2ec, weread/lib/position_mapper.lua.
Quiet Notes computes its own DOM-layout pages; it does not reuse KOReader page
counts or synchronize cloud progress. The TypeScript implementation is local.

The demonstration prose is original sample content. Preview code is a sample
workspace, not the user's actual work.

Runtime dependencies (bundled by esbuild) retain their licenses. See
THIRD_PARTY_NOTICES.txt for the exact installed dependencies' license texts.
