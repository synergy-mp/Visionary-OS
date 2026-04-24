Visionary-OS

Visionary-OS is a browser-based assistive web app for visually impaired users. It uses the device camera to capture frames, sends them to an AI vision endpoint, and narrates short, safety-focused descriptions using text-to-speech.

Features

- Live camera feed with start/stop control
- Scene narration with urgency/hazard detection and an alert banner
- Narration history (last 3 updates) with timestamps
- Built-in resilience: request timeouts and automatic retry/backoff

Requirements

- Windows/macOS/Linux
- Node.js (recommended: latest LTS)
- A modern browser (Chrome or Edge recommended) with camera permission enabled

Setup

1. Install dependencies

   npm install

2. Configure environment variables

Create or edit the .env file in the project root and set your API keys:

GROQ_API_KEY="YOUR_GROQ_KEY_HERE"

Optional (only used if Groq fails and Gemini fallback is configured):

GEMINI_API_KEY="YOUR_GEMINI_KEY_HERE"
GEMINI_API_KEY_2="YOUR_SECOND_GEMINI_KEY_HERE"
GEMINI_MODEL="gemini-1.5-flash-8b"

Run

Start the local server:

npm start

Then open the URL shown in the terminal, typically:

http://localhost:8000/

Notes

- Do not open index.html via file://. Camera and module loading require running from http://localhost (or https).
- If port 8000 is in use, the server will automatically try the next ports (8001, 8002, ...).

How It Works (High Level)

- The browser captures a compressed frame from the camera at a fixed interval.
- The server receives the frame and calls the AI provider.
- The AI returns JSON: { description, urgency, hazard }.
- The UI shows the narration and speaks it via Web Speech API.
- Urgent/hazard results trigger the red alert banner and interrupt speech for warnings.

Troubleshooting

- Camera does not start:
  - Use http://localhost:... (not file://)
  - Allow camera permission in the browser address bar
  - Try Chrome or Edge

- No narration / “Analyzing...” keeps showing:
  - Confirm GROQ_API_KEY is set in .env
  - Restart the server after changing .env: npm start
  - Check the server console logs for API errors/rate limits

Security & Privacy

- Do not commit API keys. The repo is configured to ignore .env.
- Camera frames are processed by the configured AI provider. Use only in environments where this is acceptable.
