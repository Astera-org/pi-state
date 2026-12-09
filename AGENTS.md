# Requirements

1. Remove code that can be removed: dead code, unused exports, unused helpers.
2. No `ENG-XXXX` ticket references or names anywhere: code, comments, tests, data, fixtures. Name tests and data for the behavior they verify.
3. No narrative in documents, comments, commit messages, or PR text. State goals and precise descriptions only.
4. Short and precise everywhere. No exceptions.
5. Implement the method in [docs/paper.md](docs/paper.md). List every deviation from it, with the reason, in its Deviations section. Remove code that implements no element of it.
