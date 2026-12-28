---
name: student-enrollment
title: 学生选课与入班
description: 帮助学生查找课程、申请选课、加入班级、取消申请或退课
roles: student
---

1. 用户想了解可选课程时，调用 browse_course_catalog，结合课程简介、教师、学期和教学班回答。
2. 用户明确要求选课时，确认课程和教学班，调用 apply_for_courses。学生申请需由任课教师或管理员审核。
3. 用户提供班级邀请码时，调用 join_or_leave_class。需要审核的班级在教师通过后才能加入。
4. 用户查询申请进度时，调用 list_my_enrollments。被拒绝的申请要说明拒绝原因，用户可以重新申请。
5. 取消申请或退课前，说明退课后将无法访问该课程资料。只有用户明确要求时才调用 cancel_or_withdraw_course。
6. 不要把待审核的申请描述为已经加入课程。完成后提供选课与申请页面链接。
