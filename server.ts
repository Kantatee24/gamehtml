import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";

const DEFAULT_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyADn3rYhtnwpNboVyKzHWO3AGEwlJIU2NhCRGXl_ZxSkrQtdl8XAbVMF6Sc023LHE/exec";
const DEFAULT_SHEET_URL = "https://docs.google.com/spreadsheets/d/1IV_ut32Ce1gkNUnO5OLsIT6ntxP5LG76ko0Z-uUXa0U/edit?gid=0#gid=0";

let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    aiClient = new GoogleGenAI({
      apiKey: apiKey || "",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Config Endpoint
  app.get("/api/config", (req, res) => {
    res.json({
      googleScriptUrl: process.env.GOOGLE_SCRIPT_URL || DEFAULT_SCRIPT_URL,
      googleSheetUrl: process.env.GOOGLE_SHEET_URL || DEFAULT_SHEET_URL,
      hasGeminiKey: !!process.env.GEMINI_API_KEY,
    });
  });

  // Submit Score to Google Sheet Apps Script
  app.post("/api/submit-score", async (req, res) => {
    try {
      const {
        studentName,
        studentId,
        studentClass,
        testType,
        score,
        maxScore,
        percentage,
        timeSpent,
        scriptUrl,
      } = req.body;

      if (!studentName || !studentId || score === undefined || !testType) {
        return res.status(400).json({
          success: false,
          error: "กรุณากรอกข้อมูล ชื่อ-นามสกุล, รหัสนักศึกษา, และคะแนนให้ครบถ้วน",
        });
      }

      const targetScriptUrl = scriptUrl || process.env.GOOGLE_SCRIPT_URL || DEFAULT_SCRIPT_URL;

      const payload = {
        studentName,
        studentId,
        studentClass: studentClass || "กลุ่มเรียนที่ 1",
        testType,
        score,
        maxScore,
        percentage: typeof percentage === "number" ? `${percentage}%` : percentage,
        status: (typeof percentage === "number" ? percentage : parseInt(percentage) || 0) >= 60 ? "ผ่าน" : "ไม่ผ่าน",
        timeSpent: timeSpent || "-",
        timestamp: new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }),
      };

      console.log("Submitting score to Google Sheet Apps Script:", targetScriptUrl, payload);

      // Construct search parameters to append to URL so doGet handles them if 302 redirect converts POST to GET
      const queryParams = new URLSearchParams();
      Object.entries(payload).forEach(([k, v]) => queryParams.append(k, String(v)));
      
      const fullTargetUrl = targetScriptUrl.includes("?")
        ? `${targetScriptUrl}&${queryParams.toString()}`
        : `${targetScriptUrl}?${queryParams.toString()}`;

      let sheetResponseText = "";
      let httpStatusCode = 200;

      try {
        const response = await fetch(fullTargetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          redirect: "follow",
        });

        httpStatusCode = response.status;
        sheetResponseText = await response.text();
      } catch (fetchErr: any) {
        console.warn("Fetch with POST failed, trying GET fallback...", fetchErr?.message);

        const response2 = await fetch(fullTargetUrl, {
          method: "GET",
          redirect: "follow",
        });

        httpStatusCode = response2.status;
        sheetResponseText = await response2.text();
      }

      console.log("Apps Script Response Text:", sheetResponseText.slice(0, 300));

      // Check if response contains Google Apps Script Error HTML
      const isScriptMissingDoPost =
        sheetResponseText.includes("Script function not found: doPost") ||
        sheetResponseText.includes("Script function not found");
      const isHtmlErrorPage =
        sheetResponseText.includes("<!DOCTYPE html>") ||
        sheetResponseText.includes("<html") ||
        sheetResponseText.includes("Google Apps Script");

      let parsedJson: any = null;
      try {
        parsedJson = JSON.parse(sheetResponseText);
      } catch (e) {
        // Not JSON
      }

      if (isScriptMissingDoPost) {
        return res.status(400).json({
          success: false,
          isScriptError: true,
          error: "Google Apps Script ยังไม่ได้สร้างฟังก์ชัน doPost หรือยังไม่ได้วางโค้ดใน Google Sheet",
          details: "พบข้อความจาก Google: 'Script function not found: doPost'",
          scriptResponseBody: sheetResponseText,
        });
      }

      if (isHtmlErrorPage && !parsedJson) {
        return res.status(400).json({
          success: false,
          isScriptError: true,
          error: "Google Apps Script ตอบกลับเป็นหน้า HTML ข้อผิดพลาด (กรุณาเช็คการตั้งค่า Permission หรือโค้ดใน Apps Script)",
          details: sheetResponseText.slice(0, 200),
          scriptResponseBody: sheetResponseText,
        });
      }

      if (parsedJson && parsedJson.result === "error") {
        return res.status(400).json({
          success: false,
          isScriptError: true,
          error: `Apps Script แจ้งข้อผิดพลาด: ${parsedJson.error || "Unknown error"}`,
          scriptResponseBody: sheetResponseText,
        });
      }

      res.json({
        success: true,
        message: "บันทึกข้อมูลคะแนนลง Google Sheet เรียบร้อยแล้ว!",
        googleSheetUrl: process.env.GOOGLE_SHEET_URL || DEFAULT_SHEET_URL,
        submittedData: payload,
        scriptResponseBody: sheetResponseText,
      });
    } catch (err: any) {
      console.error("Error submitting score to Google Sheet:", err);
      res.status(500).json({
        success: false,
        error: "เกิดข้อผิดพลาดในการเชื่อมต่อกับ Google Sheet Apps Script",
        details: err?.message || String(err),
      });
    }
  });

  // Endpoint to test an Apps Script Web App URL
  app.post("/api/test-script-url", async (req, res) => {
    try {
      const { scriptUrl } = req.body;
      const targetUrl = scriptUrl || process.env.GOOGLE_SCRIPT_URL || DEFAULT_SCRIPT_URL;

      const testPayload = {
        studentName: "ทดสอบระบบ",
        studentId: "TEST-999",
        studentClass: "ทดสอบ",
        testType: "ระบบทดสอบการเชื่อมต่อ",
        score: 10,
        maxScore: 10,
        percentage: "100%",
        status: "ผ่าน",
        timeSpent: "0m 10s",
        timestamp: new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }),
      };

      const queryParams = new URLSearchParams();
      Object.entries(testPayload).forEach(([k, v]) => queryParams.append(k, String(v)));
      
      const fullTargetUrl = targetUrl.includes("?")
        ? `${targetUrl}&${queryParams.toString()}`
        : `${targetUrl}?${queryParams.toString()}`;

      const response = await fetch(fullTargetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(testPayload),
        redirect: "follow",
      });

      const responseText = await response.text();

      if (responseText.includes("Script function not found")) {
        return res.json({
          ok: false,
          message: "ไม่พบฟังก์ชัน doPost ใน Apps Script กรุณาตรวจสอบโค้ดใน Google Sheet",
          rawResponse: responseText.slice(0, 300),
        });
      }

      if (responseText.includes("<!DOCTYPE html>") || responseText.includes("<html")) {
        return res.json({
          ok: false,
          message: "Apps Script คืนค่าเป็นหน้าเว็บ HTML (อาจยังไม่ได้ตั้งค่าสิทธิ์ 'ทุกคน / Anyone' หรือต้องวางโค้ดใหม่)",
          rawResponse: responseText.slice(0, 300),
        });
      }

      return res.json({
        ok: true,
        message: "เชื่อมต่อกับ Google Apps Script สำเร็จพร้อมใช้งาน!",
        rawResponse: responseText.slice(0, 300),
      });
    } catch (err: any) {
      return res.json({
        ok: false,
        message: `เกิดข้อผิดพลาดในการเชื่อมต่อ: ${err?.message || String(err)}`,
      });
    }
  });

  // AI HTML Tutor Endpoint using Gemini API
  app.post("/api/ai-tutor", async (req, res) => {
    try {
      const { prompt, codeContext, topic } = req.body;

      if (!prompt) {
        return res.status(400).json({ success: false, error: "กรุณาระบุคำถามหรือข้อความ" });
      }

      if (!process.env.GEMINI_API_KEY) {
        return res.json({
          success: true,
          answer: `🤖 **AI Tutor (โหมดจำลอง)**\n\nคำตอบสำหรับคำถาม "${prompt}":\n\nในภาษา HTML แท็กพื้นฐานประกอบด้วย \`<html>\`, \`<head>\`, และ \`<body>\` เสมอ ตัวอย่างเช่น:\n\`\`\`html\n<!DOCTYPE html>\n<html>\n  <head><title>My Page</title></head>\n  <body>\n    <h1>สวัสดี HTML!</h1>\n  </body>\n</html>\n\`\`\`\n*(สามารถตั้งค่า GEMINI_API_KEY เพื่อเปิดใช้งาน AI เต็มรูปแบบ)*`,
        });
      }

      const ai = getGeminiClient();

      const systemInstruction = `คุณคือ "ครูเพชร" AI Tutor ผู้เชี่ยวชาญด้านการสอนภาษา HTML ภาษาไทย
หน้าที่ของคุณ:
1. สอนบทเรียน HTML ให้ผู้เรียนเข้าใจง่าย มีตัวอย่างโค้ดพร้อมคำอธิบาย
2. ช่วยตรวจสอบโค้ด HTML แก้ไขจุดที่ผิด และอธิบายว่าทำไมถึงผิด
3. ตอบสุภาพ ใช้ภาษาไทยที่เป็นกันเอง ให้กำลังใจผู้เรียน
${codeContext ? `\nโค้ด HTML ปัจจุบันของผู้เรียนคือ:\n\`\`\`html\n${codeContext}\n\`\`\`` : ""}
${topic ? `\nผู้เรียนกำลังเรียนเรื่อง: ${topic}` : ""}`;

      const response = await ai.models.generateContent({
        model: "gemini-3.6-flash",
        contents: prompt,
        config: {
          systemInstruction,
          temperature: 0.7,
        },
      });

      const answer = response.text || "ขออภัย ไม่สามารถสร้างคำตอบได้ในขณะนี้";

      res.json({
        success: true,
        answer,
      });
    } catch (err: any) {
      console.error("Error in AI Tutor endpoint:", err);
      res.status(500).json({
        success: false,
        error: "เกิดข้อผิดพลาดในการเชื่อมต่อกับ AI Tutor",
        details: err?.message || String(err),
      });
    }
  });

  // Vite middleware setup
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
