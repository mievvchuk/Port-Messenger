import { describe, expect, test } from "vitest";
import { acceptUpdate, type GroupState } from "../src/chat/groups.ts";
import { decodeContent, encodeContent } from "../src/chat/content.ts";

const m = (id: string) => ({ id, name: id.toUpperCase(), phone: `+${id}` });
const base: GroupState = { id: "g1", name: "Друзі", createdBy: "a", members: [m("a"), m("b"), m("c")], version: 1, updatedAt: 1000 };

describe("content encoding", () => {
  test("round-trips group text and updates", () => {
    expect(decodeContent(encodeContent({ k: "gtext", g: "g1", text: "hi" }))).toEqual({ k: "gtext", g: "g1", text: "hi" });
    expect(decodeContent(encodeContent({ k: "gupdate", group: base }))).toEqual({ k: "gupdate", group: base });
  });
  test("plain strings from v0.1.0 clients are direct text", () => {
    expect(decodeContent("просто текст")).toEqual({ k: "text", text: "просто текст" });
    expect(decodeContent('{"not":"ours"}')).toEqual({ k: "text", text: '{"not":"ours"}' });
  });
});

describe("acceptUpdate", () => {
  test("a new group is accepted when both sender and I are members", () => {
    expect(acceptUpdate(undefined, base, "a", "b")).toEqual(base);
  });
  test("a new group from a non-member sender is rejected", () => {
    expect(acceptUpdate(undefined, base, "x", "b")).toBeNull();
  });
  test("a new group that does not include me is rejected", () => {
    expect(acceptUpdate(undefined, base, "a", "z")).toBeNull();
  });
  test("any member can add people and rename", () => {
    const next = { ...base, name: "Нова назва", members: [...base.members, m("d")], version: 2, updatedAt: 2000 };
    expect(acceptUpdate(base, next, "b", "c")).toEqual(next);
  });
  test("only the creator can remove other members", () => {
    const removeC = { ...base, members: [m("a"), m("b")], version: 2, updatedAt: 2000 };
    expect(acceptUpdate(base, removeC, "b", "a")).toBeNull();
    expect(acceptUpdate(base, removeC, "a", "b")).toEqual(removeC);
  });
  test("a member can remove themselves (leave)", () => {
    const bLeaves = { ...base, members: [m("a"), m("c")], version: 2, updatedAt: 2000 };
    expect(acceptUpdate(base, bLeaves, "b", "a")).toEqual(bLeaves);
  });
  test("stale or replayed versions are ignored", () => {
    expect(acceptUpdate(base, { ...base, name: "старе" }, "a", "b")).toBeNull();
  });
  test("updates from outsiders are ignored", () => {
    expect(acceptUpdate(base, { ...base, name: "злам", version: 9, updatedAt: 9 }, "x", "b")).toBeNull();
  });
  test("the creator cannot be changed", () => {
    expect(acceptUpdate(base, { ...base, createdBy: "b", version: 2, updatedAt: 2000 }, "b", "a")).toBeNull();
  });
  test("more than 50 members is rejected", () => {
    const big = { ...base, members: Array.from({ length: 51 }, (_, i) => m(`u${i}`)).concat(), version: 2, updatedAt: 2 };
    big.members[0] = m("a"); big.members[1] = m("b");
    expect(acceptUpdate(base, big, "a", "b")).toBeNull();
  });
});

import { describeChange, membersLabel } from "../src/chat/groups.ts";
describe("describeChange", () => {
  test("changes made by others", () => {
    expect(describeChange(undefined, base, "a", "A", "b")).toBe("A створив(ла) групу «Друзі»");
    expect(describeChange(base, { ...base, members: [...base.members, m("d")] }, "b", "B", "a")).toBe("B додав(ла) D");
    expect(describeChange(base, { ...base, members: [m("a"), m("c")] }, "b", "B", "a")).toBe("B вийшов(ла) з групи");
    expect(describeChange(base, { ...base, members: [m("a"), m("c")] }, "a", "A", "b")).toBe("A видалив(ла) вас");
  });
  test("my own changes read naturally", () => {
    expect(describeChange(undefined, base, "a", "Ви", "a")).toBe("Ви створили групу «Друзі»");
    expect(describeChange(base, { ...base, members: [m("a"), m("c")] }, "b", "Ви", "b")).toBe("Ви вийшли з групи");
    expect(describeChange(base, { ...base, members: [...base.members, m("d")], name: "Нова" }, "a", "Ви", "a"))
      .toBe("Ви перейменували групу на «Нова», додали D");
  });
});

describe("membersLabel", () => {
  test("Ukrainian plural forms", () => {
    expect([1, 2, 4, 5, 11, 21, 22, 25].map(membersLabel)).toEqual([
      "1 учасник", "2 учасники", "4 учасники", "5 учасників", "11 учасників", "21 учасник", "22 учасники", "25 учасників",
    ]);
  });
});
