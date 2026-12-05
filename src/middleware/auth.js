const jwt = require("jsonwebtoken");
const config = require("../config");
const { fail } = require("../utils/http");

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return fail(res, 401, "Authentication required.");
  }

  const token = header.slice(7).trim();

  if (!token) {
    return fail(res, 401, "Token is missing.");
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret);

    if (!payload.id) {
      return fail(res, 401, "Invalid session payload.");
    }

    req.user = {
      id: payload.id,
      email: payload.email,
      role: payload.role || "student",
    };

    return next();
  } catch (err) {
    console.error("JWT verification error:", err.name, err.message);

    return fail(res, 401, "Invalid or expired session.");
  }
}

function optionalAuth(req, res, next) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return next();
  }

  try {
    const token = header.slice(7).trim();
    const payload = jwt.verify(token, config.jwtSecret);

    if (payload.id) {
      req.user = {
        id: payload.id,
        email: payload.email,
        role: payload.role || "student",
      };
    }
  } catch (err) {
    console.error("Optional JWT error:", err.message);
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
