import test from "node:test";
import assert from "node:assert/strict";

function planIntent(role, text) {
  if (role === "student" && /(作业|没交|未交|未提交)/.test(text)) return "homework_status";
  if (role === "student" && /(成绩|多少分|测验|小测|期中)/.test(text)) return "score_status";
  if (/(出题|组卷|能力测评|模拟题|练习题|自测)/.test(text) && !/课程|数据分析|管理学|概率|细胞|\d+\s*道/.test(text)) return "follow_up";
  return "course_qa";
}

test("student homework question routes to academic data", () => {
  assert.equal(planIntent("student", "我还有多少作业没交？"), "homework_status");
});

test("missing quiz params ask for follow-up", () => {
  assert.equal(planIntent("student", "给我出一套模拟题"), "follow_up");
});
