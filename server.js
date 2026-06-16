const express = require("express");
const multer = require("multer");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const dotenv = require("dotenv");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

dotenv.config();
const app = express();
const upload = multer({ storage: multer.memoryStorage() });

if (!process.env.GOOGLE_API_KEY) {
  console.error("❌ GOOGLE_API_KEY missing");
  process.exit(1);
}

const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);
app.use(express.json({ limit: "20mb" }));
app.use(express.static(path.join(__dirname, "public")));

/* ===================================================== ANALYZE ===== */
app.post("/analyze", upload.array("images"), async (req, res) => {
  try {
    const { subjects, dailyHours, wakeTime, sleepTime, availability, mode, aspirantType, prompt } = req.body;
    let subjectList = [];
    try { subjectList = JSON.parse(subjects || "[]"); } catch(e){}
    if (!subjectList.length) return res.status(400).json({ error: "At least one subject required" });
    if (!dailyHours || Number(dailyHours) <= 0) return res.status(400).json({ error: "Daily hours required" });

    const today = new Date();
    const examDates = subjectList.map(s => new Date(s.examDate)).filter(d => !isNaN(d));
    if (!examDates.length) return res.status(400).json({ error: "Valid exam date required" });

    const latestExam = new Date(Math.max(...examDates));
    const startDate = new Date(today); startDate.setDate(today.getDate() + 1);
    const endDate = new Date(latestExam); endDate.setDate(latestExam.getDate() - 1);
    const startStr = startDate.toISOString().split("T")[0];
    const endStr = endDate.toISOString().split("T")[0];

    const subjectSummary = subjectList.map(s =>
      `- ${s.name} (Exam: ${s.examDate}, Priority: ${s.priority || "Medium"})`
    ).join("\n");

    const modeDesc = mode === "combo"
      ? "COMBINATION MODE: Mix 2 subjects per session strategically."
      : "MULTI-SUBJECT MODE: Each session = ONE subject. Rotate daily.";

    const aiPrompt = `You are an expert adaptive study planner AI.

SUBJECTS:
${subjectSummary}

SCHEDULE:
- Wake: ${wakeTime || "06:00"}, Sleep: ${sleepTime || "23:00"}
- Daily study hours: ${dailyHours}
- Routine: ${availability || "Flexible"}
- Mode: ${modeDesc}
- Aspirant: ${aspirantType === "multi" ? "Multiple exams" : "Single exam"}

AUTO-PRIORITY RULES:
1. Closest exam date = highest priority
2. Hard difficulty = more time
3. Last 2-3 days before each exam: REVISION + MOCK TEST only

Generate ONLY this markdown table:
| Date | Subject | Topics | Difficulty | Slot | Time | Hours | Activity | Priority | Mode |

RULES:
- One row = 1 hour session, Hours = 1
- Generate exactly ${dailyHours} study rows + break rows per day
- Dates: ${startStr} to ${endStr}
- Add BREAK rows (Subject=BREAK, Hours=0.5) after every 2-3 consecutive study rows
- Slot: Morning/Afternoon/Evening/Night based on wake=${wakeTime||"06:00"} sleep=${sleepTime||"23:00"}
- Difficulty: Easy/Medium/Hard
- Priority: Low/Medium/High/Critical (auto by days-to-exam)
- Mode: Single or Combo
- In Combo mode Topics can be "SubjA: Topic + SubjB: Topic"
- NO text outside the table

Extra: ${prompt || "None"}

Begin immediately.`;

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: { temperature: 0.4, maxOutputTokens: 16384 }
    });

    const parts = [aiPrompt];
    if (req.files && req.files.length) {
      for (const file of req.files) {
        parts.push({ inlineData: { data: file.buffer.toString("base64"), mimeType: file.mimetype }});
      }
    }

    const result = await model.generateContent(parts);
    let text = result.response.text();
    text = text.replace(/```markdown|```/g, "").trim();
    res.json({ text });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || "Failed to generate study plan" });
  }
});

/* ===================================================== RESCHEDULE ===== */
app.post("/reschedule", upload.none(), async (req, res) => {
  try {
    const { pendingTopics, examDate, dailyHours, wakeTime, sleepTime } = req.body;
    const topics = JSON.parse(pendingTopics || "[]");
    if (!topics.length) return res.json({ text: "" });

    const today = new Date();
    const exam = new Date(examDate);
    const start = new Date(today); start.setDate(today.getDate() + 1);
    const end = new Date(exam); end.setDate(exam.getDate() - 1);

    const aiPrompt = `Reschedule ONLY these missed study sessions:
${topics.map(t => "- " + t).join("\n")}

Generate ONLY a markdown table:
| Date | Subject | Topics | Difficulty | Slot | Time | Hours | Activity | Priority | Mode |

RULES: One row = 1hr, Dates: ${start.toISOString().split("T")[0]} to ${end.toISOString().split("T")[0]}, Priority=High for all rescheduled, no extra text.`;

    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash", generationConfig: { temperature: 0.4 }});
    const result = await model.generateContent(aiPrompt);
    let text = result.response.text();
    text = text.replace(/```markdown|```/g, "").trim();
    res.json({ text });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to reschedule" });
  }
});

/* ===================================================== PDF ===== */
app.post("/generate-pdf", async (req, res) => {
  try {
    const { rows, subjects, studentName, mode } = req.body;
    const ts = Date.now();
    const pyScript = `/tmp/genpdf_${ts}.py`;
    const outPdf = `/tmp/timetable_${ts}.pdf`;

    const scriptContent = buildPyScript(rows, subjects, studentName, mode, outPdf);
    fs.writeFileSync(pyScript, scriptContent, "utf8");
    execSync(`python3 "${pyScript}"`, { timeout: 60000 });

    const pdfBuffer = fs.readFileSync(outPdf);
    try { fs.unlinkSync(pyScript); fs.unlinkSync(outPdf); } catch(e){}

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="study-timetable.pdf"');
    res.send(pdfBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "PDF generation failed: " + err.message });
  }
});

function buildPyScript(rows, subjects, studentName, mode, outPath) {
  const R = JSON.stringify(rows || []);
  const S = JSON.stringify(subjects || []);
  const name = (studentName || "Student").replace(/'/g, "\\'");
  const modeStr = (mode || "multi");
  const now = new Date().toLocaleDateString('en-US', { year:'numeric', month:'long', day:'numeric'});

  return `# -*- coding: utf-8 -*-
import json, sys, math
from datetime import datetime
from collections import defaultdict, OrderedDict
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.platypus import (SimpleDocTemplate, Table, TableStyle, Paragraph,
                                  Spacer, PageBreak, HRFlowable)
from reportlab.pdfgen import canvas as rcv

ROWS = json.loads(${JSON.stringify(R)})
SUBJECTS = json.loads(${JSON.stringify(S)})
STUDENT = '${name}'
MODE = '${modeStr}'
OUT = ${JSON.stringify(outPath)}
GEN_DATE = '${now}'

# Colors
DARK    = colors.HexColor('#0D0D14')
CREAM   = colors.HexColor('#F5F0E8')
RED     = colors.HexColor('#E84A2F')
BLUE    = colors.HexColor('#2563EB')
GOLD    = colors.HexColor('#C9952A')
GREEN   = colors.HexColor('#1A7A4A')
PURPLE  = colors.HexColor('#7C3AED')
TEAL    = colors.HexColor('#0D9488')
ORANGE  = colors.HexColor('#EA580C')
PINK    = colors.HexColor('#DB2777')
MUTED   = colors.HexColor('#8B8578')
BORDER  = colors.HexColor('#D6CFC3')
LIGHT   = colors.HexColor('#FAF7F2')
BRK_BG  = colors.HexColor('#ECFDF5')
BRK_FG  = colors.HexColor('#166534')
WHITE   = colors.white
STRIPE1 = colors.HexColor('#FFFFFF')
STRIPE2 = colors.HexColor('#F9F6F0')

SUBJ_COLORS = [RED,BLUE,GOLD,GREEN,PURPLE,TEAL,ORANGE,PINK,
               colors.HexColor('#BE185D'), colors.HexColor('#0369A1')]
sc_map = {}
for i,s in enumerate(SUBJECTS):
    sc_map[s.get('name','')] = SUBJ_COLORS[i % len(SUBJ_COLORS)]

def scolor(nm):
    if not nm or nm.upper() in ('BREAK',''):
        return GREEN
    for k,v in sc_map.items():
        if k.lower() in nm.lower(): return v
    return BLUE

PRIO_BG = {'Critical':colors.HexColor('#FEE2E2'),'High':colors.HexColor('#FEF3C7'),
            'Medium':colors.HexColor('#DBEAFE'),'Low':colors.HexColor('#DCFCE7')}
PRIO_FG = {'Critical':colors.HexColor('#991B1B'),'High':colors.HexColor('#92400E'),
            'Medium':colors.HexColor('#1E3A8A'),'Low':colors.HexColor('#166534')}
DIFF_BG = {'Hard':colors.HexColor('#FEE2E2'),'Medium':colors.HexColor('#FEF9C3'),
            'Easy':colors.HexColor('#DCFCE7')}
DIFF_FG = {'Hard':colors.HexColor('#991B1B'),'Medium':colors.HexColor('#854D0E'),
            'Easy':colors.HexColor('#166534')}
SLOT_CLR = {
    'Morning'  :(colors.HexColor('#FEF3C7'), colors.HexColor('#92400E')),
    'Afternoon':(colors.HexColor('#DBEAFE'), colors.HexColor('#1E3A8A')),
    'Evening'  :(colors.HexColor('#EDE9FE'), colors.HexColor('#4C1D95')),
    'Night'    :(colors.HexColor('#1F2937'), colors.HexColor('#D1D5DB')),
}

PW, PH = landscape(A4)
MG = 16*mm
styles = getSampleStyleSheet()

def ps(name='Normal', **kw):
    return ParagraphStyle('x'+str(id(kw)), parent=styles[name], **kw)

def P(txt, **kw):
    return Paragraph(str(txt), ps(**kw))

def HR():
    return HRFlowable(width='100%', thickness=1.5, color=RED, spaceAfter=6)

story = []

# ============================================================
# COVER PAGE
# ============================================================
story.append(Spacer(1, 28*mm))
story.append(P('<font color="#E84A2F">STUDY</font>MIND AI',
               fontSize=56, fontName='Helvetica-Bold', textColor=DARK, alignment=TA_CENTER, spaceAfter=3))
story.append(P('Adaptive Study Timetable',
               fontSize=20, fontName='Helvetica', textColor=MUTED, alignment=TA_CENTER, spaceAfter=2))
story.append(HRFlowable(width='55%', thickness=3, color=RED, hAlign='CENTER', spaceAfter=10))
story.append(Spacer(1, 6*mm))
story.append(P(f'Prepared for: <b>{STUDENT}</b>',
               fontSize=15, fontName='Helvetica', textColor=DARK, alignment=TA_CENTER, spaceAfter=3))
story.append(P(f'Generated: {GEN_DATE} &nbsp;|&nbsp; Mode: <b>{"Multi-Subject" if MODE=="multi" else "Combination"}</b>',
               fontSize=10, fontName='Helvetica', textColor=MUTED, alignment=TA_CENTER, spaceAfter=16))
story.append(Spacer(1, 8*mm))

# Subject cards
if SUBJECTS:
    chunk_size = 4
    for ci in range(0, len(SUBJECTS), chunk_size):
        chunk = SUBJECTS[ci:ci+chunk_size]
        cw_each = (PW - 2*MG) / chunk_size
        cells = []
        for s in chunk:
            sc = scolor(s.get('name',''))
            inner = Table([
                [P(f'<b>{s.get("name","")}</b>', fontSize=12, fontName='Helvetica-Bold',
                   textColor=WHITE, alignment=TA_CENTER)],
                [P(f'Exam: {s.get("examDate","")}', fontSize=8, fontName='Helvetica',
                   textColor=WHITE, alignment=TA_CENTER)],
                [P(f'Priority: {s.get("priority","Medium")}', fontSize=8, fontName='Helvetica',
                   textColor=WHITE, alignment=TA_CENTER)],
            ], colWidths=[cw_each - 10*mm])
            inner.setStyle(TableStyle([
                ('BACKGROUND',(0,0),(-1,-1),sc),
                ('TOPPADDING',(0,0),(-1,-1),10),('BOTTOMPADDING',(0,0),(-1,-1),10),
                ('LEFTPADDING',(0,0),(-1,-1),8),('RIGHTPADDING',(0,0),(-1,-1),8),
            ]))
            cells.append(inner)
        while len(cells) < chunk_size:
            cells.append(P(''))
        row_t = Table([cells], colWidths=[cw_each]*chunk_size)
        row_t.setStyle(TableStyle([('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4),
                                   ('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)]))
        story.append(row_t)
        story.append(Spacer(1,4*mm))

story.append(Spacer(1, 10*mm))
feats = ['Break Reminders','Auto Priority','Morning & Night Slots','Reschedule','Multi-Aspirant','PDF Export']
fw = (PW-2*MG)/len(feats)
fc = [[P(f, fontSize=8, fontName='Helvetica-Bold', textColor=DARK, alignment=TA_CENTER) for f in feats]]
ft = Table(fc, colWidths=[fw]*len(feats))
ft.setStyle(TableStyle([('BOX',(0,0),(-1,-1),1,BORDER),('INNERGRID',(0,0),(-1,-1),0.5,BORDER),
                        ('BACKGROUND',(0,0),(-1,-1),LIGHT),('TOPPADDING',(0,0),(-1,-1),7),
                        ('BOTTOMPADDING',(0,0),(-1,-1),7)]))
story.append(ft)
story.append(PageBreak())

# ============================================================
# WEEKLY SUMMARY
# ============================================================
story.append(P('Weekly Overview', fontSize=22, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=4))
story.append(HR())
story.append(Spacer(1,4*mm))

weeks = defaultdict(list)
for r in ROWS:
    try:
        d = datetime.strptime(r['date'].strip(), '%Y-%m-%d')
        wk = d.isocalendar()[1]; yr = d.isocalendar()[0]
        weeks[(yr,wk)].append(r)
    except: pass

for (yr,wk), wrows in sorted(weeks.items()):
    non_brk = [r for r in wrows if r.get('subject','').upper() not in ('BREAK','')]
    if not wrows: continue
    try:
        fd = datetime.strptime(wrows[0]['date'].strip(), '%Y-%m-%d')
        wlabel = f"Week {wk} — {fd.strftime('%b %d, %Y')}"
    except: wlabel = f"Week {wk}"
    story.append(P(wlabel, fontSize=12, fontName='Helvetica-Bold', textColor=BLUE, spaceAfter=4))

    sh = defaultdict(float)
    for r in non_brk: sh[r.get('subject','')] += float(r.get('hours',1) or 1)

    if sh:
        n = min(len(sh), 8)
        cw = (PW-2*MG)/n
        cells2 = []
        for subj, hrs in sorted(sh.items(), key=lambda x:-x[1])[:n]:
            sc = scolor(subj)
            cells2.append(P(f'<b>{subj}</b><br/>{hrs}h', fontSize=8, fontName='Helvetica',
                            textColor=WHITE, alignment=TA_CENTER))
        wt = Table([cells2], colWidths=[cw]*len(cells2))
        wts = [('TOPPADDING',(0,0),(-1,-1),8),('BOTTOMPADDING',(0,0),(-1,-1),8),
               ('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4)]
        for idx, (subj, _) in enumerate(sorted(sh.items(), key=lambda x:-x[1])[:n]):
            wts.append(('BACKGROUND',(idx,0),(idx,0), scolor(subj)))
        wt.setStyle(TableStyle(wts))
        story.append(wt)
    story.append(Spacer(1,6*mm))

story.append(PageBreak())

# ============================================================
# DAILY TIMETABLE
# ============================================================
story.append(P('Daily Study Timetable', fontSize=22, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=4))
story.append(HR())
story.append(Spacer(1,4*mm))

COL_W = [26*mm, 36*mm, 60*mm, 22*mm, 24*mm, 18*mm, 32*mm, 22*mm, 18*mm]
HDR = ['Date','Subject','Topics','Difficulty','Slot','Hrs','Activity','Priority','Mode']
hdr_row = [P(h, fontSize=8, fontName='Helvetica-Bold', textColor=WHITE, alignment=TA_CENTER) for h in HDR]

tbl_rows = [hdr_row]
tstyle = [
    ('BACKGROUND',(0,0),(-1,0), DARK),
    ('TOPPADDING',(0,0),(-1,-1),5),('BOTTOMPADDING',(0,0),(-1,-1),5),
    ('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4),
    ('GRID',(0,0),(-1,-1),0.4, BORDER),
    ('FONTSIZE',(0,0),(-1,-1),8),
    ('VALIGN',(0,0),(-1,-1),'MIDDLE'),
    ('ALIGN',(3,0),(-1,-1),'CENTER'),
]

ri = 1
by_date = OrderedDict()
for r in ROWS:
    d = r.get('date','').strip()
    by_date.setdefault(d, []).append(r)

prev_date = None
for date_str, drows in by_date.items():
    if not date_str: continue
    try:
        do = datetime.strptime(date_str, '%Y-%m-%d')
        dlabel = do.strftime('%A, %B %d %Y')
    except: dlabel = date_str

    sep = [P(f'<b>{dlabel}</b>', fontSize=9, fontName='Helvetica-Bold', textColor=DARK)]
    sep += [P('') for _ in range(8)]
    tbl_rows.append(sep)
    tstyle.append(('BACKGROUND',(0,ri),(-1,ri), colors.HexColor('#E8E2DA')))
    tstyle.append(('SPAN',(0,ri),(-1,ri)))
    ri += 1

    for r in drows:
        is_brk = r.get('subject','').strip().upper() in ('BREAK','')
        subj = r.get('subject','').strip()
        sc = scolor(subj)
        diff = r.get('difficulty','').strip()
        slot = r.get('slot','').strip()
        slot1 = slot.split()[0] if slot else ''
        sl_bg, sl_fg = SLOT_CLR.get(slot1, (WHITE, DARK))
        prio = r.get('priority','').strip()
        bg_strip = STRIPE1 if ri % 2 == 0 else STRIPE2

        if is_brk:
            row = [
                P(date_str if date_str != prev_date else '', fontSize=7, textColor=MUTED),
                P('☕  BREAK', fontSize=8, fontName='Helvetica-Bold', textColor=BRK_FG, alignment=TA_CENTER),
                P('Rest & recharge — step away from your desk', fontSize=8, textColor=BRK_FG),
                P('', fontSize=8),
                P(slot, fontSize=7, textColor=sl_fg, alignment=TA_CENTER),
                P(str(r.get('hours','0.5')), fontSize=8, alignment=TA_CENTER),
                P(r.get('activity','Rest'), fontSize=8, textColor=BRK_FG),
                P('', fontSize=8),
                P('', fontSize=8),
            ]
            tstyle.append(('BACKGROUND',(0,ri),(-1,ri), BRK_BG))
        else:
            row = [
                P(date_str if date_str != prev_date else '', fontSize=8, fontName='Helvetica-Bold', textColor=DARK),
                P(f'<b>{subj}</b>', fontSize=9, fontName='Helvetica-Bold', textColor=WHITE, alignment=TA_CENTER),
                P(r.get('topics',''), fontSize=8, textColor=DARK),
                P(diff, fontSize=8, fontName='Helvetica-Bold',
                  textColor=DIFF_FG.get(diff, DARK), alignment=TA_CENTER),
                P(slot, fontSize=8, textColor=sl_fg, alignment=TA_CENTER),
                P(str(r.get('hours','1')), fontSize=9, fontName='Helvetica-Bold', alignment=TA_CENTER),
                P(r.get('activity',''), fontSize=8, textColor=DARK),
                P(prio, fontSize=8, fontName='Helvetica-Bold',
                  textColor=PRIO_FG.get(prio, DARK), alignment=TA_CENTER),
                P(r.get('mode',''), fontSize=7, textColor=MUTED, alignment=TA_CENTER),
            ]
            tstyle.append(('BACKGROUND',(1,ri),(1,ri), sc))
            tstyle.append(('BACKGROUND',(3,ri),(3,ri), DIFF_BG.get(diff, bg_strip)))
            tstyle.append(('BACKGROUND',(4,ri),(4,ri), sl_bg))
            tstyle.append(('BACKGROUND',(7,ri),(7,ri), PRIO_BG.get(prio, bg_strip)))

        tbl_rows.append(row)
        prev_date = date_str
        ri += 1

main_t = Table(tbl_rows, colWidths=COL_W, repeatRows=1)
main_t.setStyle(TableStyle(tstyle))
story.append(main_t)
story.append(PageBreak())

# ============================================================
# LEGEND PAGE
# ============================================================
story.append(P('Reference Guide & Legend', fontSize=20, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=4))
story.append(HR())

# Priority table
story.append(P('Priority System (Auto-Assigned)', fontSize=13, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=5))
pt_data = [['Level','Days to Exam','Meaning','Color'],
           ['Critical','0-3 days','Drop everything else — this exam is imminent','Red'],
           ['High','4-7 days','Top priority this week, minimize distractions','Amber'],
           ['Medium','8-21 days','Steady daily coverage, maintain schedule','Blue'],
           ['Low','22+ days','Awareness level — regular light sessions','Green']]
pt = Table(pt_data, colWidths=[30*mm,28*mm,130*mm,25*mm])
pts = [('BACKGROUND',(0,0),(-1,0),DARK),('TEXTCOLOR',(0,0),(-1,0),WHITE),
       ('FONTNAME',(0,0),(-1,0),'Helvetica-Bold'),('FONTSIZE',(0,0),(-1,-1),9),
       ('GRID',(0,0),(-1,-1),0.5,BORDER),('TOPPADDING',(0,0),(-1,-1),6),
       ('BOTTOMPADDING',(0,0),(-1,-1),6),('LEFTPADDING',(0,0),(-1,-1),8),
       ('BACKGROUND',(0,1),(0,1),colors.HexColor('#FEE2E2')),
       ('BACKGROUND',(0,2),(0,2),colors.HexColor('#FEF3C7')),
       ('BACKGROUND',(0,3),(0,3),colors.HexColor('#DBEAFE')),
       ('BACKGROUND',(0,4),(0,4),colors.HexColor('#DCFCE7'))]
pt.setStyle(TableStyle(pts))
story.append(pt)
story.append(Spacer(1,7*mm))

# Break rules
story.append(P('Break Reminder Rules', fontSize=13, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=5))
br_data = [['Rule','Details'],
           ['Continuous Study Limit','Maximum 2.5 hours without a break (app notifies you!)'],
           ['Short Break','20 minutes after every 2-3 study sessions'],
           ['Long Break','45-60 minutes after 5+ hours total in a day'],
           ['Break Activities','Walk, stretch, hydrate, deep breaths — NO screens'],
           ['Notification','Browser push notification fires at each break row time']]
bt = Table(br_data, colWidths=[55*mm,165*mm])
bt.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),DARK),('TEXTCOLOR',(0,0),(-1,0),WHITE),
                        ('FONTNAME',(0,0),(-1,0),'Helvetica-Bold'),('FONTSIZE',(0,0),(-1,-1),9),
                        ('GRID',(0,0),(-1,-1),0.5,BORDER),('TOPPADDING',(0,0),(-1,-1),6),
                        ('BOTTOMPADDING',(0,0),(-1,-1),6),('LEFTPADDING',(0,0),(-1,-1),8),
                        ('ROWBACKGROUNDS',(0,1),(-1,-1),[WHITE,BRK_BG])]))
story.append(bt)
story.append(Spacer(1,7*mm))

# Modes
story.append(P('Study Modes Explained', fontSize=13, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=5))
md_data = [['Mode','How It Works','Best For'],
           ['Multi-Subject','Each 1-hour session = one subject only. Subjects rotate by day.','Beginners, structured learners, subjects with far exam dates'],
           ['Combination','Two subjects combined in one session (e.g. 40min Math + 20min Physics).','Advanced students, last-month prep, conceptually linked subjects']]
mdt = Table(md_data, colWidths=[38*mm,110*mm,72*mm])
mdt.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),DARK),('TEXTCOLOR',(0,0),(-1,0),WHITE),
                         ('FONTNAME',(0,0),(-1,0),'Helvetica-Bold'),('FONTSIZE',(0,0),(-1,-1),9),
                         ('GRID',(0,0),(-1,-1),0.5,BORDER),('TOPPADDING',(0,0),(-1,-1),7),
                         ('BOTTOMPADDING',(0,0),(-1,-1),7),('LEFTPADDING',(0,0),(-1,-1),8),
                         ('ROWBACKGROUNDS',(0,1),(-1,-1),[colors.HexColor('#EFF6FF'),colors.HexColor('#F0FDF4')])]))
story.append(mdt)
story.append(Spacer(1,7*mm))

# Time slots
story.append(P('Time Slot Guide', fontSize=13, fontName='Helvetica-Bold', textColor=DARK, spaceAfter=5))
sl_data = [['Slot','Timing','Best For'],
           ['Morning','Wake + 0-3 hrs','Hard topics, new concepts, deep focus work'],
           ['Afternoon','12:00 – 16:00','Practice problems, exercises, medium difficulty'],
           ['Evening','16:00 – 20:00','Revision, flashcards, lighter topics, notes'],
           ['Night','Sleep – 3 hrs','Quick review, summarize, plan next day']]
slt = Table(sl_data, colWidths=[32*mm,42*mm,146*mm])
slt.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),DARK),('TEXTCOLOR',(0,0),(-1,0),WHITE),
                         ('FONTNAME',(0,0),(-1,0),'Helvetica-Bold'),('FONTSIZE',(0,0),(-1,-1),9),
                         ('GRID',(0,0),(-1,-1),0.5,BORDER),('TOPPADDING',(0,0),(-1,-1),6),
                         ('BOTTOMPADDING',(0,0),(-1,-1),6),('LEFTPADDING',(0,0),(-1,-1),8),
                         ('BACKGROUND',(0,1),(1,1),colors.HexColor('#FEF3C7')),
                         ('BACKGROUND',(0,2),(1,2),colors.HexColor('#DBEAFE')),
                         ('BACKGROUND',(0,3),(1,3),colors.HexColor('#EDE9FE')),
                         ('BACKGROUND',(0,4),(1,4),colors.HexColor('#F9FAFB'))]))
story.append(slt)

# ============================================================
# BUILD
# ============================================================
def footer(c, d):
    c.saveState()
    c.setFont('Helvetica', 8)
    c.setFillColor(MUTED)
    c.drawString(MG, 10*mm, f'StudyMind AI  |  {STUDENT}')
    c.drawRightString(PW-MG, 10*mm, f'Page {c.getPageNumber()}')
    c.restoreState()

doc = SimpleDocTemplate(OUT, pagesize=landscape(A4),
                         leftMargin=MG, rightMargin=MG, topMargin=20*mm, bottomMargin=16*mm,
                         title='AI Study Timetable', author=STUDENT)
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print('Done:', OUT)
`;
}

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`✅ Server running at http://localhost:${PORT}`));
