import assert from "node:assert/strict";
import test from "node:test";

import { AccessController } from "../src/bridge/access.js";

test("DingTalk staff grants preserve digits, match prefix case and never fold group routes or opaque IDs", () => {
  for (const [stored, callback] of [["wb000013", "WB000013"], ["Ai027", "aI027"]]) {
    const access = new AccessController({ channel: "dingtalk", pairedSenderIds: [stored] });
    assert.equal(access.requireAccess(callback, "cidRoom").allowed, true);
    assert.equal(access.requireAccess("stranger", callback).allowed, false);
    access.allow(callback); assert.deepEqual(access.listPairedSenderIds(), [stored]);
    access.remove(callback); assert.equal(access.isAllowed(stored), false);
    const fixed = new AccessController({ channel: "dingtalk", allowedSenderIds: [callback] });
    assert.equal(fixed.isConfigured(stored), true); assert.equal(fixed.isPaired(stored), false);
    assert.equal(new AccessController({ channel: "feishu", pairedSenderIds: [stored] }).isAllowed(callback), false);
  }
  const access = new AccessController({ channel: "dingtalk", pairedSenderIds: ["cidRoom", "wb-opaque123", "wb0012"] });
  assert.equal(access.requireAccess("x", "cidroom").allowed, false);
  assert.equal(access.isAllowed("WB-opaque123"), false);
  assert.equal(access.isAllowed("WB12"), false);
});

test("unknown users require approval from the local management page", () => {
  const access = new AccessController({ allowedSenderIds: [] });

  const challenge = access.requireAccess("alice@im.wechat");

  assert.equal(challenge.allowed, false);
  assert.match(challenge.message, /management page/i);
  assert.equal(access.isAllowed("alice@im.wechat"), false);

  access.allow("alice@im.wechat");

  assert.equal(access.isAllowed("alice@im.wechat"), true);
});

test("configured allowlist users are allowed without pairing", () => {
  const access = new AccessController({ allowedSenderIds: ["owner@im.wechat"] });

  assert.equal(access.requireAccess("owner@im.wechat").allowed, true);
  assert.equal(access.requireAccess("stranger@im.wechat").allowed, false);
});

test("an explicitly allowed conversation grants group-wide access while other chats do not", () => {
  const access = new AccessController({ allowedSenderIds: ["oc_trusted_group"] });

  assert.equal(access.requireAccess("ou_member", "oc_trusted_group").allowed, true);
  assert.equal(access.requireAccess("ou_member", "oc_other_group").allowed, false);
});
