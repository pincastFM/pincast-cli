// `npm run goldens`: runs the tests with the kit's switch on, so the conformance suite writes the files
// in test/goldens instead of comparing with them. UPDATE_GOLDENS=1 npm test does the same in a shell
// that takes a variable before a command. This way works in every shell.
process.env.UPDATE_GOLDENS = '1'
const { startVitest } = await import('vitest/node')
const vitest = await startVitest('test', [], { watch: false })
await vitest.close()
