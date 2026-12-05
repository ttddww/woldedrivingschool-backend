const supabase = require('../supabaseClient');
const supabaseAdmin = require("../supabaseAdmin");
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { ok, fail, asyncHandler } = require('../utils/http');
const { loadUserBundle, sendMail, notify } = require('../services/helpers');

const router = express.Router();

function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

const registerSchema = z.object({
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  email: z.string().email().max(180),
  phone: z.string().min(7).max(40),
  password: z.string().min(8).max(200),
  dateOfBirth: z.string().max(20).optional().nullable(),
  addressLine: z.string().max(200).optional().nullable(),
  city: z.string().max(80).optional().nullable(),
  state: z.string().max(40).optional().nullable(),
  postalCode: z.string().max(20).optional().nullable(),
  programId: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number().int().positive().nullable().optional(),
  ),
  drivingExperience: z.string().max(80).optional().nullable(),
  preferredTime: z.string().max(80).optional().nullable(),
  emergencyContactName: z.string().max(120).optional().nullable(),
  emergencyContactPhone: z.string().max(40).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

// router.post(
//   '/register',
//   validate(registerSchema),
//   asyncHandler(async (req, res) => {
//     const data = req.validated;
//     const existing = await db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(data.email);
//     if (existing) return fail(res, 409, 'An account with that email already exists.');

//     if (data.programId) {
//       const program = await db.prepare('SELECT id FROM programs WHERE id = ? AND is_active = 1').get(data.programId);
//       if (!program) return fail(res, 400, 'Unknown or inactive program.');
//     }

//     const passwordHash = bcrypt.hashSync(data.password, 12);
//     const created = await db.transaction(async () => {
//       const info = await db
//         .prepare(`INSERT INTO users (email, password_hash, role) VALUES (?, ?, 'STUDENT')`)
//         .run(data.email.toLowerCase(), passwordHash);
//       await db.prepare(
//         `INSERT INTO student_profiles (
//           user_id, first_name, last_name, phone, date_of_birth, address_line, city, state, postal_code,
//           program_id, driving_experience, preferred_time, emergency_contact_name, emergency_contact_phone, notes
//         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
//       ).run(
//         info.lastInsertRowid,
//         data.firstName,
//         data.lastName,
//         data.phone,
//         data.dateOfBirth || null,
//         data.addressLine || null,
//         data.city || null,
//         data.state || 'VA',
//         data.postalCode || null,
//         data.programId || null,
//         data.drivingExperience || null,
//         data.preferredTime || null,
//         data.emergencyContactName || null,
//         data.emergencyContactPhone || null,
//         data.notes || null,
//       );
//       return info.lastInsertRowid;
//     })();

//     const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(created);
//     const bundle = await loadUserBundle(user.id);
//     await notify({
//       userId: user.id,
//       type: 'registration',
//       title: 'Welcome to Wolde Driving School',
//       body: 'Your student account is ready. You can book a lesson and pay for your program from the dashboard.',
//     });
//     await sendMail({
//       to: user.email,
//       subject: 'Registration received — Wolde Driving School',
//       text: `Hi ${data.firstName},\n\nThank you for registering with Wolde Driving School in Alexandria, VA.\nYou can log in anytime to book lessons and complete payment.\n\nPhone: 703-398-9915\n`,
//     });

//     return ok(res, { token: signToken(user), user: bundle }, 201);
//   }),
// );


router.post(
  "/register",
  validate(registerSchema),
  asyncHandler(async (req, res) => {
    const data = req.validated;

    // Validate program before creating the Supabase account.
    if (data.programId) {
      const program = await db
        .prepare("SELECT id FROM programs WHERE id = ? AND is_active = 1")
        .get(data.programId);

      if (!program) {
        return fail(res, 400, "Unknown or inactive program.");
      }
    }

    // 1. Create the authentication account in Supabase.
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: data.email.toLowerCase(),
      password: data.password,
      options: {
        data: {
          first_name: data.firstName,
          last_name: data.lastName,
          role: "STUDENT",
        },
      },
    });

    if (authError) {
      if (
        authError.message.toLowerCase().includes("already registered") ||
        authError.message.toLowerCase().includes("already exists")
      ) {
        return fail(res, 409, "An account with that email already exists.");
      }

      console.error("Supabase registration error:", authError);
      return fail(res, 400, "Unable to create your account.");
    }

    // 2. Get the Supabase-generated user ID.
    const userId = authData.user?.id;
    console.log("Supabase user ID:", userId);

    if (!userId) {
      return fail(res, 400, "Account creation failed.");
    }

    // 3. Insert additional student information into student_profiles.
    const { error: profileError } = await supabase
      .from("student_profiles")
      .insert({
        user_id: userId,
        first_name: data.firstName,
        last_name: data.lastName,
        phone: data.phone,
        date_of_birth: data.dateOfBirth || null,
        address_line: data.addressLine || null,
        city: data.city || null,
        state: data.state || "VA",
        postal_code: data.postalCode || null,
        program_id: data.programId || null,
        driving_experience: data.drivingExperience || null,
        preferred_time: data.preferredTime || null,
        emergency_contact_name: data.emergencyContactName || null,
        emergency_contact_phone: data.emergencyContactPhone || null,
        notes: data.notes || null,
      });

    if (profileError) {
      console.error("Student profile creation error:", profileError);
      return fail(
        res,
        500,
        "Your account was created, but your student profile could not be saved. Please contact support.",
      );
    }

    // 4. Send registration notification.

    await notify({
      userId,
      type: "registration",
      title: "Welcome to Wolde Driving School",
      body: "Your student account is ready. You can book a lesson and pay for your program from the dashboard.",
    });

    // 5. Send welcome email.
    await sendMail({
      to: authData.user.email,
      subject: "Registration received — Wolde Driving School",
      text: `Hi ${data.firstName},

Thank you for registering with Wolde Driving School in Alexandria, VA.
You can log in anytime to book lessons and complete payment.

Phone: 703-398-9915
`,
    });

    // 6. Return the Supabase authentication information.
    return ok(
      res,
      {
        token: authData.session?.access_token || null,
        user: {
          id: userId,
          email: authData.user.email,
          role: "STUDENT",
          firstName: data.firstName,
          lastName: data.lastName,
        },
        requiresEmailConfirmation: !authData.session,
      },
      201,
    );
  }),
);




router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        ok: false,
        error: "Email and password are required.",
      });
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error || !data.user) {
      return res.status(401).json({
        ok: false,
        error: "Invalid email or password.",
      });
    }

    const user = data.user;

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("student_profiles")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();

    if (profileError) {
      console.error("Profile lookup error:", profileError);

      return res.status(500).json({
        ok: false,
        error: "Unable to load student profile.",
      });
    }

    if (!profile) {
      return res.status(404).json({
        ok: false,
        error: "Student profile not found.",
      });
    }

    const token = signToken({
      id: user.id,
      email: user.email,
      role: profile.role || "student",
    });

    return res.json({
      ok: true,
      token,
      user: {
        id: user.id,
        email: user.email,
        role: profile.role || "student",
        firstName: profile.first_name,
        lastName: profile.last_name,
        phone: profile.phone,
        programId: profile.program_id,
      },
    });
  } catch (err) {
    console.error("Login error:", err);

    return res.status(500).json({
      ok: false,
      error: "Login failed.",
    });
  }
});





router.get("/me", requireAuth, async (req, res) => {
  try {
    const { data: profile, error } = await supabaseAdmin
      .from("student_profiles")
      .select("*")
      .eq("user_id", req.user.id)
      .maybeSingle();

    if (error) {
      console.error("Profile lookup error:", error);

      return res.status(500).json({
        ok: false,
        error: "Unable to load student profile.",
      });
    }

    if (!profile) {
      return res.status(404).json({
        ok: false,
        error: "Student profile not found.",
      });
    }

    return res.json({
      ok: true,
      user: {
        id: req.user.id,
        email: req.user.email,
        role: profile.role || "student",
        firstName: profile.first_name,
        lastName: profile.last_name,
        phone: profile.phone,
        programId: profile.program_id,
      },
    });
  } catch (err) {
    console.error("Me route error:", err);

    return res.status(500).json({
      ok: false,
      error: "Unable to retrieve user.",
    });
  }
});



router.patch(
  '/me',
  requireAuth,
  validate(
    z.object({
      firstName: z.string().min(1).max(80).optional(),
      lastName: z.string().min(1).max(80).optional(),
      phone: z.string().min(7).max(40).optional(),
      dateOfBirth: z.string().max(20).optional().nullable(),
      addressLine: z.string().max(200).optional().nullable(),
      city: z.string().max(80).optional().nullable(),
      state: z.string().max(40).optional().nullable(),
      postalCode: z.string().max(20).optional().nullable(),
      programId: z.preprocess(
        (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
        z.number().int().positive().nullable().optional(),
      ),
      drivingExperience: z.string().max(80).optional().nullable(),
      preferredTime: z.string().max(80).optional().nullable(),
      emergencyContactName: z.string().max(120).optional().nullable(),
      emergencyContactPhone: z.string().max(40).optional().nullable(),
      notes: z.string().max(2000).optional().nullable(),
    }),
  ),
  async (req, res) => {
    const data = req.validated;
    if (data.programId) {
      const program = await db.prepare('SELECT id FROM programs WHERE id = ? AND is_active = 1').get(data.programId);
      if (!program) return fail(res, 400, 'Unknown or inactive program.');
    }
    const profile = await db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(req.user.id);
    if (!profile) return fail(res, 404, 'Profile not found.');
    await db.prepare(
      `UPDATE student_profiles SET
        first_name = COALESCE(?, first_name),
        last_name = COALESCE(?, last_name),
        phone = COALESCE(?, phone),
        date_of_birth = COALESCE(?, date_of_birth),
        address_line = COALESCE(?, address_line),
        city = COALESCE(?, city),
        state = COALESCE(?, state),
        postal_code = COALESCE(?, postal_code),
        program_id = COALESCE(?, program_id),
        driving_experience = COALESCE(?, driving_experience),
        preferred_time = COALESCE(?, preferred_time),
        emergency_contact_name = COALESCE(?, emergency_contact_name),
        emergency_contact_phone = COALESCE(?, emergency_contact_phone),
        notes = COALESCE(?, notes),
        updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ?`,
    ).run(
      data.firstName ?? null,
      data.lastName ?? null,
      data.phone ?? null,
      data.dateOfBirth ?? null,
      data.addressLine ?? null,
      data.city ?? null,
      data.state ?? null,
      data.postalCode ?? null,
      data.programId ?? null,
      data.drivingExperience ?? null,
      data.preferredTime ?? null,
      data.emergencyContactName ?? null,
      data.emergencyContactPhone ?? null,
      data.notes ?? null,
      req.user.id,
    );
    return ok(res, { user: await loadUserBundle(req.user.id) });
  },
);

router.post(
  '/change-password',
  requireAuth,
  validate(
    z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8).max(200),
    }),
  ),
  async (req, res) => {
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(req.validated.currentPassword, user.password_hash)) {
      return fail(res, 400, 'Current password is incorrect.');
    }
    await db.prepare(`UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
      bcrypt.hashSync(req.validated.newPassword, 12),
      user.id,
    );
    return ok(res, { message: 'Password updated.' });
  },
);

const RESET_GENERIC =
  'If an account exists for that email, you will receive password reset instructions shortly.';

router.post(
  '/forgot-password',
  validate(z.object({ email: z.string().email() })),
  asyncHandler(async (req, res) => {
    const user = await db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(req.validated.email);
    if (user && user.is_active) {
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await db.prepare(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES (?, ?, (CURRENT_TIMESTAMP + INTERVAL '1 hour'))`,
      ).run(user.id, tokenHash);
      const resetUrl = `${config.frontendUrl}/reset-password?token=${token}`;
      await sendMail({
        to: user.email,
        subject: 'Password reset — Wolde Driving School',
        text: `Use this link within one hour to reset your password:\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
      });
    }
    return ok(res, { message: RESET_GENERIC });
  }),
);

router.post(
  '/reset-password',
  validate(
    z.object({
      token: z.string().min(16),
      password: z.string().min(8).max(200),
    }),
  ),
  async (req, res) => {
    const tokenHash = crypto.createHash('sha256').update(req.validated.token).digest('hex');
    const row = await db
      .prepare(
        `SELECT * FROM password_reset_tokens
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
      )
      .get(tokenHash);
    if (!row) return fail(res, 400, 'This reset link is invalid or has expired.');
    await db.transaction(async () => {
      await db.prepare(`UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
        bcrypt.hashSync(req.validated.password, 12),
        row.user_id,
      );
      await db.prepare(`UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?`).run(row.id);
    })();
    return ok(res, { message: 'Password updated. You can log in with your new password.' });
  },
);

module.exports = router;
