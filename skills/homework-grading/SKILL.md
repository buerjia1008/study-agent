---
name: homework-grading
title: 作业与测评批阅
description: 发布作业时设置自动批改，批阅、改判、重新批改并公布成绩
roles: teacher,admin
---

1. 创建作业时，教师可以设置是否自动批改。单选题、多选题、判断题和有确定答案的填空题支持自动批改。
2. 批阅前读取学生的提交记录和逐题评分。开放题可以生成参考分和评分分析；设置为人工评分的题目必须由教师给分。
3. 教师可以修改自动评分或参考评分。参考分不能直接作为最终成绩。
4. 标准答案有误时，先核对题目，再更正答案并重新批改。询问或确认是否保留教师的人工改判。
5. 所有正式作业和测评都需要教师复核，包括只有客观题的作业。
6. 复核通过后，只有教师明确选择公布，成绩才对学生可见。公布前学生看到的是待批阅。
7. 修改已公布成绩会使该成绩回到待复核状态，需要重新复核并公布。
8. 学生提出成绩申诉后，教师查看原作答和评分，必要时改判，并回复申诉。

相关工具：
- 创建和发布作业：save_teacher_homework、publish_homework，使用 auto_grade 设置自动批改。
- 查询批阅进度和详情：list_grades、get_grading_detail。
- 生成开放题参考分：suggest_homework_grade、suggest_assessment_grade。
- 逐题评分、改判和复核：review_submission。
- 批量自动批改、复核、公布或撤回成绩：batch_grade_submissions。
- 更正标准答案并重新批改：correct_task_answer。
- 退回提交：return_submission。
- 处理申诉：list_grade_appeals、resolve_grade_appeal。
- 延期、关闭、重新开放或复制任务：manage_teaching_task。
