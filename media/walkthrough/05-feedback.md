![Class Teacher](../icon.png)

# Review corrections and give feedback

Under each session the **Corrections** view lists every hold and every note. A hold that broke several rules expands into one child per rule with its source. The tooltip shows the teacher's note, the mode and the precheck result.

- Click an entry to open the file it is about.
- Right-click and choose **Show Correction** for the full panel, including the held action.
- Press the thumbs up (**Agree**) or thumbs down (**Disagree**) button. Disagree asks for an optional comment.

Every press is appended to `.work/agentic-teacher/log/feedback.jsonl`. The mod reads it and tells the teacher not to repeat corrections you rejected.
