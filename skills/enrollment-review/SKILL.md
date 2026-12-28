---
name: enrollment-review
title: 选课与授课审核
description: 审核学生选课申请和教师授课申请
roles: teacher,admin
---

1. 调用 list_course_applications 获取待审核申请，可按课程或申请人筛选。
2. 教师只能审核自己所授课程的学生选课申请。教师授课申请只能由管理员审核。
3. 向用户列出申请人、身份、课程、院系和申请说明。不要主动展示手机号等无关个人信息。
4. 用户明确决定后，调用 review_course_applications。通过学生申请时，优先使用学生选择的教学班；未指定时由系统分配合适班级。
5. 拒绝申请必须有用户给出的原因。没有原因时先询问用户。
6. 班级入班申请通过 get_class 查看，并使用 manage_class_members 审核。
7. 审核完成后报告成功和失败的条目。
