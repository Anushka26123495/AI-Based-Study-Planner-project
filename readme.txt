# 📚 AI Adaptive Study Planner

An AI-powered study timetable generator that creates adaptive study schedules based on subjects, exam dates, priorities, available study hours, and personal routine preferences.

Built with **Node.js + Express + Google Gemini AI** and supports **PDF timetable export**.

---

## ✨ Features

* 🧠 AI-generated adaptive study plans
* 📅 Automatic scheduling until exam dates
* 🎯 Priority-based subject allocation
* ⏰ Custom wake/sleep schedule support
* 📚 Multi-subject & combo study modes
* 🔄 Reschedule missed sessions
* 🖼️ Upload images as study context (optional)
* 📄 Export study timetable to PDF
* ⚡ Fast API backend using Express

---

## 🛠 Tech Stack

* **Backend:** Node.js, Express
* **AI Model:** Google Gemini 2.5 Flash
* **File Uploads:** Multer
* **Environment Management:** Dotenv
* **PDF Generation:** Python + ReportLab

---

## 📂 Project Structure

```plaintext
ai-adaptive-study-planner/
│
├── server.js
├── package.json
├── package-lock.json
├── .env
├── public/
│
└── README.md
```

---

## 🚀 Installation

Clone the repository:

```bash
git clone https://github.com/your-username/ai-adaptive-study-planner.git
cd ai-adaptive-study-planner
```

Install dependencies:

```bash
npm install
```

Create environment variables:

```env
GOOGLE_API_KEY=your_google_api_key
```

Run development server:

```bash
npm run dev
```

Run production server:

```bash
npm start
```

Server starts at:

```plaintext
http://localhost:3000
```

---

## API Endpoints

### POST `/analyze`

Generate a personalized study plan.

#### Request

```json
{
  "subjects": [],
  "dailyHours": 6,
  "wakeTime": "06:00",
  "sleepTime": "23:00",
  "availability": "Flexible",
  "mode": "multi",
  "aspirantType": "single"
}
```

#### Response

Returns a generated timetable in markdown table format.

---

### POST `/reschedule`

Reschedule unfinished study sessions.

#### Request

```json
{
  "pendingTopics": [],
  "examDate": "YYYY-MM-DD",
  "dailyHours": 6
}
```

---

### POST `/generate-pdf`

Generate and download timetable as PDF.

#### Request

```json
{
  "rows": [],
  "subjects": [],
  "studentName": "Student"
}
```

---

## Example Workflow

1. Add subjects and exam dates
2. Set daily available study hours
3. Generate AI timetable
4. Adjust if sessions are missed
5. Export final schedule as PDF

---

## Environment Variables

```env
GOOGLE_API_KEY=your_api_key
```

> Never commit `.env` files to GitHub.

---

## Scripts

```bash
npm start
npm run dev
```

---

## Future Improvements

* User authentication
* Calendar integration
* Study analytics dashboard
* Cloud PDF storage
* Mobile responsive UI

---

## Contributing

Pull requests are welcome.

```bash
fork → branch → commit → push → pull request
```

---

## License

MIT License

---

Made with ❤️ for smarter studying.
