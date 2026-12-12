const supabase = require("../supabaseClient");
const supabaseAdmin = require("../supabaseAdmin");
const { fail } = require("../utils/http");

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return fail(res, 401, "Authentication required.");
  }

  const token = header.slice(7).trim();

  if (!token) {
    return fail(res, 401, "Token is missing.");
  }

  try {
    // Verify the Supabase access token.
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (error || !user) {
      return fail(res, 401, "Invalid or expired session.");
    }

    // Get the user's trusted role from the database.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("student_profiles")
      .select("role")
      .eq("user_id", user.id)
      .maybeSingle();

    if (profileError) {
      console.error("Authentication profile error:", profileError);
      return fail(res, 500, "Unable to verify user permissions.");
    }

    req.user = {
      id: user.id,
      email: user.email,
      role: profile?.role || "STUDENT",
    };

    return next();
  } catch (err) {
    console.error("Authentication error:", err.message);
    return fail(res, 401, "Invalid or expired session.");
  }
}

async function optionalAuth(req, res, next) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return next();
  }

  try {
    const token = header.slice(7).trim();

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (!error && user) {
      const { data: profile } = await supabaseAdmin
        .from("student_profiles")
        .select("role")
        .eq("user_id", user.id)
        .maybeSingle();

      req.user = {
        id: user.id,
        email: user.email,
        role: profile?.role || "STUDENT",
      };
    }
  } catch (err) {
    console.error("Optional authentication error:", err.message);
  }

  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return fail(res, 403, "You do not have permission.");
    }

    return next();
  };
}

function requireAdmin(req, res, next) {
  return requireRole("ADMIN")(req, res, next);
}

module.exports = {
  requireAuth,
  optionalAuth,
  requireRole,
  requireAdmin,
};
