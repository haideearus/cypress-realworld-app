const { createHash } = require("node:crypto");

// Public Git objects and Actions receipts from the original publications.
// These pin an evidence boundary, not a source of approval.
const cases = [
  Object.freeze({
    issue: 451,
    pr: 453,
    head: "40358cdd1f152c943e3d3667b9a47ffb9f9860f0",
    base: "7e671cd403d6561b32b310fe530fbfbc4feba350",
    routeHash: "277a45ae7cdb3fda86ad10bcacaa0c0d248701d271cfcef7e385f2897c207245",
    criteriaHash: "eba248351efb141ac588b5e7fd1455cf5b24dc92f1b0226b623f8ad7e8f52b02",
    verify: "52359906628",
    verifyJob: "161948871656",
    gate: "52359906948",
    gateJob: "161948872201",
    file: "src/components/UserListSearchForm.tsx",
    original: "580c0b94bbaef22fb4d9bc539bb0a748fae695a6",
    blob: "1466a3973aafd16af2a067eb89b6be9a62b9ebc2",
    test: "src/components/__tests__/UserListSearchForm.test.tsx",
    before: "0f03498af8ea6bb2f8f338b24ec82645a8c76c2d",
    after: "0f03498af8ea6bb2f8f338b24ec82645a8c76c2d",
  }),
  Object.freeze({
    issue: 452,
    pr: 454,
    head: "2df2b3870f47de0ba92e3275065996b55330012d",
    base: "7e671cd403d6561b32b310fe530fbfbc4feba350",
    routeHash: "3c2b599578e58d68c16f575f990522f993f0c8e8c1d30de93c846abd9f1eccbd",
    criteriaHash: "bc0d2e72070538de57b71fb3da1156bae9b6c3858ad5272ca825009181fe9b30",
    verify: "52400668048",
    verifyJob: "162087979655",
    gate: "52400668094",
    gateJob: "162087979415",
    file: "src/components/BankAccountItem.tsx",
    original: "98812c3fe932665ff869080814d9c96e25d959b3",
    blob: "7b9cccf1a21fdf8a695dfbce0672a46b79d3112d",
    test: "src/components/__tests__/BankAccountItem.test.tsx",
    before: "6c0e67b270d937ed2b6d2050659a818761d4cc53",
    after: "6c0e67b270d937ed2b6d2050659a818761d4cc53",
  }),
  Object.freeze({
    issue: 470,
    pr: 472,
    head: "2467a8b5b165447035c0efbb5efc8f4c8075fa9e",
    base: "79b8456470d242d5efad25e587dc1dc322c49bdb",
    routeHash: "94e90e6cfc5bb34af3d6af9ce21cc6e988fea06af1193b3bba583ae3983c74c4",
    criteriaHash: "8a711cf0f4ea9df75c6d37c7c7b9ab7182016c8a26762764043d06da27eea22f",
    verify: "52585773606",
    verifyJob: "162714154636",
    gate: "52585773428",
    gateJob: "162714152982",
    file: "src/components/SignUpForm.tsx",
    original: "ef78e77e1290645e475eb804d52605a3e6d2373f",
    blob: "d15ff8feb732dff6dc2db6b3349a6dae7c9339e1",
    test: "src/components/__tests__/SignUpForm.test.tsx",
    before: "a092098b15ca8db34eca50f635bff993267f4519",
    after: "792f41eff494d846ea88681c35445d7c68bba456",
  }),
  Object.freeze({
    issue: 473,
    pr: 477,
    head: "c74bfe2e980f172e5bbbb83d5bae873cc4a785cf",
    base: "79b8456470d242d5efad25e587dc1dc322c49bdb",
    routeHash: "d79db1e6a73b505c7e5808f9426976c0e31f53f01361e4be1b4b16a42c9f24c4",
    criteriaHash: "845992b109f37f5a847798f84cdd063004f12c6a3c03093d399c084093af01e8",
    verify: "52620848777",
    verifyJob: "162834690925",
    gate: "52620848800",
    gateJob: "162834690488",
    file: "src/machines/transactionDetailMachine.ts",
    original: "cd36caede9e92c73f254bba77163054e971f0dec",
    blob: "b0069c01828825ef59803b359742fe605f29f5cd",
    test: "src/__tests__/transactionDetailMachine.test.ts",
    before: "2bf9ea18ce80f02d10d58d1847db6fa759528269",
    after: "e76cd6911a280406cd74245991af066ebc521b0e",
  }),
  Object.freeze({
    issue: 476,
    pr: 479,
    head: "d27a468e7db7e308cae8ac8ff528accd4a31a7f3",
    base: "79b8456470d242d5efad25e587dc1dc322c49bdb",
    routeHash: "18ec7ce8a289f307b2782878170c4f84372cf0b9160368a0ff8758c10092bde3",
    criteriaHash: "e39bfdc9f483843d381737a30b0c1ceb001c59653f929ea7028666119b531483",
    verify: "52636830530",
    verifyJob: "162888567661",
    gate: "52636830326",
    gateJob: "162888564808",
    file: "src/components/UserListItem.tsx",
    original: "33c194a33d3492b90a86a6572eddc5b7fae77f4f",
    blob: "676d2edb7e84f2bbb76cb353dafe414bcae64b29",
    test: "src/__tests__/UserListItem.test.tsx",
    before: "464021e631368984e66bbc4dd58539873277bcec",
    after: "499215ee106d0c480ff965b2b6f9e7dfac71e698",
  }),
  Object.freeze({
    issue: 493,
    pr: 498,
    head: "273bc1e86f996270dcfccddfb6848c47f7fe5c3c",
    base: "99421a5367030027a1377c9620ec8d4355ff3b9e",
    routeHash: "f0b0482d99a2692ca3a000424208c2dcc993b1fc14b3134b300ef008cef1e4e7",
    criteriaHash: "44abbf91dd1f09687ae73ef91fc650175c652f9f7b3e9653931a1767a297ed64",
    verify: "52877397745",
    verifyJob: "163697483734",
    gate: "52877397706",
    gateJob: "163697483301",
    file: "src/components/TransactionNavTabs.tsx",
    original: "f27474b5440e6d23ce3344f660aaff7a44de3cc8",
    blob: "0a73ca03a24f402046c4eb4d28c914baa755a95c",
    test: "src/components/__tests__/TransactionNavTabs.test.tsx",
    before: "f12072c8df07655d8e684350c2239c1c822adf1b",
    after: "d516c34869c1f897fcecbaf623fc43919c66f703",
  }),
];

const lookup = issue => cases.find(plan => plan.issue === issue);

// Only exact, reviewed test harness edits. Never apply a patch from a log,
// issue, model reply or PR description.
function edits(issue, text) {
  function replace(from, to, count = 1) {
    const pieces = text.split(from);
    if (pieces.length !== count + 1) throw new Error("Unexpected test fixture");
    text = pieces.join(to);
  }
  switch (issue) {
    case 451:
    case 452:
      break; // The app changes and tests already passed verify.
    case 470:
      // MUI includes its required marker in the label. Anchor the whole
      // name so Password cannot accidentally match Confirm Password.
      replace('screen.getByLabelText(label)', 'screen.getByLabelText(new RegExp("^" + label + "\\\\s*\\\\*?$"))');
      break;
    case 473:
      replace("interpret, Interpreter, State", "interpret, InterpreterFrom, StateFrom");
      replace("Interpreter<any, any, any, any>", "InterpreterFrom<typeof transactionDetailMachine>");
      replace("State<any, any>", "StateFrom<typeof transactionDetailMachine>", 3);
      replace(".context.results[0].id", ".context.results?.[0]?.id", 5);
      break;
    case 476:
      // The project's Vitest setup already registers the DOM matchers.
      replace('import "@testing-library/jest-dom";', 'import type {} from "@testing-library/jest-dom";');
      break;
    case 493:
      replace('import { render, screen }', 'import { act, fireEvent, render, screen }');
      for (const tab of ["friendsTab", "mineTab"]) replace(tab + ".click();", "fireEvent.click(" + tab + ");");
      for (const op of ['push("/contacts")', 'push("/personal")', "goBack()", "goForward()"]) {
        replace("    history." + op + ";", "    act(() => history." + op + ");", op.startsWith("go") ? 2 : 1);
      }
      break;
    default:
      throw new Error("Unknown recovery");
  }
  return text;
}

// Compare Git's content identities before and after the edit, including
// the last newline. Old tests may not be replaced or newly weakened.
const gitBlob = text => createHash("sha1")
  .update("blob " + Buffer.byteLength(text) + "\0" + text)
  .digest("hex");

function repairTest(plan, input) {
  if (!plan || plan !== lookup(plan.issue) || typeof input !== "string" ||
      Buffer.byteLength(input) > 32768 || gitBlob(input) !== plan.before)
    throw new Error("Unrecognized original test");
  const result = edits(plan.issue, input);
  if (gitBlob(result) !== plan.after) throw new Error("Unexpected repaired test");
  return result;
}

module.exports = { lookup, repairTest, edits };
