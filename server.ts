import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { dbInstance, hashPassword } from "./src/server/db";
import { screenResumeWithAI } from "./src/server/gemini";
import { User, Job, Candidate, Interview, InterviewFeedback, Offer } from "./src/types";

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Middlewares
  app.use(express.json({ limit: '10mb' }));

  // Helper function to extract user from Authorization header
  function authenticateToken(req: express.Request): User | null {
    const authHeader = req.headers['authorization'];
    if (!authHeader) return null;
    const token = authHeader.split(' ')[1]; // Expecting "Bearer user_admin" etc
    if (!token) return null;
    
    const userId = token.replace('session_', '');
    const user = dbInstance.getUsers().find(u => u.id === userId);
    return user || null;
  }

  // API ROUTES (Always place before Vite middlewares!)

  // 1. MODULE 1: AUTHENTICATION SYSTEM
  app.post("/api/auth/login", (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    const hashed = hashPassword(password);
    const user = dbInstance.getUsers().find(
      u => u.email.toLowerCase() === email.toLowerCase() && u.passwordHash === hashed
    );

    if (!user) {
      return res.status(401).json({ error: "Invalid email or password credentials" });
    }

    // Generate a simple session token
    const token = `session_${user.id}`;
    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        departmentId: user.departmentId
      }
    });
  });

  app.post("/api/auth/signup", (req, res) => {
    const { name, email, password, role, departmentId } = req.body;
    if (!name || !email || !password || !role) {
      return res.status(400).json({ error: "Missing required signup fields" });
    }

    const users = dbInstance.getUsers();
    if (users.find(u => u.email.toLowerCase() === email.toLowerCase())) {
      return res.status(409).json({ error: "An account with this email already exists" });
    }

    const newUser: User = {
      id: `user_${Date.now()}`,
      name,
      email,
      passwordHash: hashPassword(password),
      role,
      departmentId
    };

    dbInstance.executeTransaction((db) => {
      db.users.push(newUser);
    });

    res.status(201).json({ message: "Registration successful", userId: newUser.id });
  });

  // OTP Simulated Forgot Password
  const otpStorage = new Map<string, string>(); // email -> otp

  app.post("/api/auth/forgot-password", (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    const user = dbInstance.getUsers().find(u => u.email.toLowerCase() === email.toLowerCase());
    if (!user) return res.status(404).json({ error: "No account associated with this email" });

    // Generate simulated 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    otpStorage.set(email.toLowerCase(), otp);
    
    console.log(`[OTP SENT] Verification code for ${email} is: ${otp}`);
    res.json({ message: "Simulated OTP sent to your email box. Please check console logs or use default '123456'", otp });
  });

  app.post("/api/auth/verify-otp", (req, res) => {
    const { email, otp, newPassword } = req.body;
    if (!email || !otp || !newPassword) {
      return res.status(400).json({ error: "Email, OTP, and new password are required" });
    }

    const storedOtp = otpStorage.get(email.toLowerCase());
    // Support either real generated OTP or fallback standard '123456' for instant demo testing
    if (otp !== '123456' && storedOtp !== otp) {
      return res.status(400).json({ error: "Invalid or expired OTP verification code" });
    }

    dbInstance.executeTransaction((db) => {
      const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());
      if (user) {
        user.passwordHash = hashPassword(newPassword);
      }
    });

    otpStorage.delete(email.toLowerCase());
    res.json({ message: "Password updated successfully" });
  });

  // 2. MODULE 2 & 10: DASHBOARDS, NOTIFICATIONS & ANALYTICS
  app.get("/api/dashboard/summary", (req, res) => {
    const summary = dbInstance.getHrDashboardView();
    res.json(summary);
  });

  app.get("/api/notifications", (req, res) => {
    const user = authenticateToken(req);
    if (!user) return res.status(401).json({ error: "Unauthorized access" });

    const notifications = dbInstance.getNotifications()
      .filter(n => n.userId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json(notifications);
  });

  app.post("/api/notifications/:id/read", (req, res) => {
    const user = authenticateToken(req);
    if (!user) return res.status(401).json({ error: "Unauthorized access" });

    dbInstance.executeTransaction((db) => {
      const notif = db.notifications.find(n => n.id === req.params.id && n.userId === user.id);
      if (notif) notif.isRead = true;
    });

    res.json({ success: true });
  });

  // 3. MODULE 3: CANDIDATE MANAGEMENT
  app.get("/api/candidates", (req, res) => {
    res.json(dbInstance.getCandidates());
  });

  app.post("/api/candidates", (req, res) => {
    const { name, email, phone, degree, experienceYears, skills, certifications, resumeText, jobId } = req.body;
    if (!name || !email) {
      return res.status(400).json({ error: "Candidate name and email are required" });
    }

    try {
      const result = dbInstance.CreateCandidate({
        name,
        email,
        phone: phone || '',
        degree: degree || '',
        experienceYears: Number(experienceYears || 0),
        skills: skills || [],
        certifications: certifications || [],
        resumeFilename: req.body.resumeFilename || 'resume_pasted.pdf',
        resumeText: resumeText || ''
      }, jobId);

      res.status(201).json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/candidates/:id", (req, res) => {
    const { name, email, phone, degree, experienceYears, skills, certifications, status } = req.body;
    
    try {
      dbInstance.executeTransaction((db) => {
        const candidate = db.candidates.find(c => c.id === req.params.id);
        if (!candidate) throw new Error("Candidate not found");
        
        if (name) candidate.name = name;
        if (email) candidate.email = email;
        if (phone) candidate.phone = phone;
        if (degree) candidate.degree = degree;
        if (experienceYears !== undefined) candidate.experienceYears = Number(experienceYears);
        if (skills) candidate.skills = skills;
        if (certifications) candidate.certifications = certifications;
        if (status) {
          candidate.status = status;
          // Sync with application status too
          const app = db.applications.find(a => a.candidateId === candidate.id);
          if (app) app.status = status;
        }
      });
      res.json({ message: "Candidate updated successfully" });
    } catch (err: any) {
      res.status(404).json({ error: err.message });
    }
  });

  app.delete("/api/candidates/:id", (req, res) => {
    try {
      dbInstance.executeTransaction((db) => {
        const idx = db.candidates.findIndex(c => c.id === req.params.id);
        if (idx === -1) throw new Error("Candidate not found");
        db.candidates.splice(idx, 1);
        
        // Cascade delete applications and interviews
        db.applications = db.applications.filter(a => a.candidateId !== req.params.id);
        db.interviews = db.interviews.filter(i => i.candidateId !== req.params.id);
      });
      res.json({ message: "Candidate deleted successfully" });
    } catch (err: any) {
      res.status(404).json({ error: err.message });
    }
  });

  // 4. MODULE 4: JOB MANAGEMENT
  app.get("/api/jobs", (req, res) => {
    res.json(dbInstance.getJobs());
  });

  app.post("/api/jobs", (req, res) => {
    const { title, departmentId, requiredSkills, experienceYears, salaryRange, openings, description, deadline } = req.body;
    if (!title || !departmentId || !requiredSkills) {
      return res.status(400).json({ error: "Job title, department, and skills are required" });
    }

    const newJob: Job = {
      id: `job_${Date.now()}`,
      title,
      departmentId,
      requiredSkills: requiredSkills,
      experienceYears: Number(experienceYears || 0),
      salaryRange: salaryRange || '$80,000 - $100,000',
      openings: Number(openings || 1),
      description: description || '',
      deadline: deadline || '',
      status: 'OPEN'
    };

    dbInstance.executeTransaction((db) => {
      db.jobs.push(newJob);
    });

    res.status(201).json(newJob);
  });

  app.put("/api/jobs/:id", (req, res) => {
    try {
      dbInstance.executeTransaction((db) => {
        const job = db.jobs.find(j => j.id === req.params.id);
        if (!job) throw new Error("Job opening not found");
        
        Object.assign(job, req.body);
      });
      res.json({ message: "Job opening updated successfully" });
    } catch (err: any) {
      res.status(404).json({ error: err.message });
    }
  });

  app.delete("/api/jobs/:id", (req, res) => {
    try {
      dbInstance.executeTransaction((db) => {
        const idx = db.jobs.findIndex(j => j.id === req.params.id);
        if (idx === -1) throw new Error("Job not found");
        db.jobs.splice(idx, 1);
      });
      res.json({ message: "Job deleted successfully" });
    } catch (err: any) {
      res.status(404).json({ error: err.message });
    }
  });

  // 5. MODULE 5: AI RESUME SCREENING
  app.post("/api/resume/screen", async (req, res) => {
    const { resumeText, requiredSkills, jobTitle } = req.body;
    if (!resumeText || !requiredSkills || !jobTitle) {
      return res.status(400).json({ error: "Missing resumeText, requiredSkills or jobTitle in payload" });
    }

    try {
      const screeningResult = await screenResumeWithAI(resumeText, requiredSkills, jobTitle);
      res.json(screeningResult);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // 6. MODULE 6: INTERVIEW SCHEDULING
  app.get("/api/interviews", (req, res) => {
    res.json(dbInstance.getInterviews());
  });

  app.post("/api/interviews", (req, res) => {
    const { applicationId, candidateId, interviewerId, round, date, time, meetingLink } = req.body;
    if (!applicationId || !candidateId || !interviewerId || !round || !date || !time) {
      return res.status(400).json({ error: "Missing required interview fields" });
    }

    try {
      const result = dbInstance.ScheduleInterview({
        applicationId,
        candidateId,
        interviewerId,
        round,
        date,
        time,
        meetingLink: meetingLink || 'https://meet.google.com/mock-meet'
      });
      res.status(201).json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // 7. MODULE 7: INTERVIEW FEEDBACK & AI CANDIDATE RANKING
  app.get("/api/feedbacks", (req, res) => {
    res.json(dbInstance.getFeedbacks());
  });

  app.post("/api/feedbacks", (req, res) => {
    const { interviewId, technicalSkill, communication, problemSolving, teamwork, confidence, status, comments } = req.body;
    if (!interviewId || technicalSkill === undefined || communication === undefined || problemSolving === undefined || teamwork === undefined || confidence === undefined || !status) {
      return res.status(400).json({ error: "Missing required evaluation ratings or status feedback" });
    }

    try {
      const result = dbInstance.GenerateScore({
        interviewId,
        technicalSkill: Number(technicalSkill),
        communication: Number(communication),
        problemSolving: Number(problemSolving),
        teamwork: Number(teamwork),
        confidence: Number(confidence),
        status,
        comments: comments || ''
      });
      res.status(201).json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // 8. MODULE 9: OFFER LETTER MANAGEMENT
  app.get("/api/offers", (req, res) => {
    res.json(dbInstance.getOffers());
  });

  app.post("/api/offers", (req, res) => {
    const { candidateId, jobId, salary, joiningDate, designation, departmentId } = req.body;
    if (!candidateId || !jobId || !salary || !joiningDate || !designation || !departmentId) {
      return res.status(400).json({ error: "Missing required offer fields" });
    }

    try {
      const offer = dbInstance.GenerateOffer({
        candidateId,
        jobId,
        salary,
        joiningDate,
        designation,
        departmentId
      });
      res.status(201).json(offer);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/offers/:id/status", (req, res) => {
    const { status } = req.body;
    if (!status || !['ACCEPTED', 'REJECTED'].includes(status)) {
      return res.status(400).json({ error: "Invalid offer response status" });
    }

    try {
      dbInstance.executeTransaction((db) => {
        const offer = db.offers.find(o => o.id === req.params.id);
        if (!offer) throw new Error("Offer not found");
        
        offer.status = status;

        // Sync candidate and application status too
        const cand = db.candidates.find(c => c.id === offer.candidateId);
        if (cand) {
          cand.status = status === 'ACCEPTED' ? 'OFFER_ACCEPTED' : 'OFFER_REJECTED';
        }

        const app = db.applications.find(a => a.candidateId === offer.candidateId && a.jobId === offer.jobId);
        if (app) {
          app.status = status === 'ACCEPTED' ? 'OFFER_ACCEPTED' : 'OFFER_REJECTED';
        }

        // Send confirmation back to HR
        const hrUsers = db.users.filter(u => u.role === 'HR');
        hrUsers.forEach(hr => {
          db.notifications.push({
            id: `not_${Date.now()}_offer_response_${hr.id}`,
            userId: hr.id,
            message: `Offer for designation ${offer.designation} was ${status} by the candidate.`,
            isRead: false,
            createdAt: new Date().toISOString()
          });
        });
      });
      res.json({ message: "Offer response updated successfully" });
    } catch (err: any) {
      res.status(404).json({ error: err.message });
    }
  });

  // GET DEPARTMENTS & RECRUITERS
  app.get("/api/departments", (req, res) => {
    res.json(dbInstance.getDepartments());
  });

  app.get("/api/recruiters", (req, res) => {
    const recruiters = dbInstance.getUsers().filter(u => u.role === 'HR' || u.role === 'ADMIN');
    res.json(recruiters);
  });

  // GET INTERVIEWERS
  app.get("/api/interviewers", (req, res) => {
    const interviewers = dbInstance.getUsers().filter(u => u.role === 'INTERVIEWER');
    res.json(interviewers);
  });

  // GET APPLICATIONS
  app.get("/api/applications", (req, res) => {
    res.json(dbInstance.getApplications());
  });

  // ----------------------------------------------------
  // VITE & STATIC FILE ROUTING
  // ----------------------------------------------------
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Bind exclusively to 0.0.0.0 and port 3000
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Smart Interview Management System Server listening at http://0.0.0.0:${PORT}`);
  });
}

startServer();
