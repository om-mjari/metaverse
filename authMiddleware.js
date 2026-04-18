const jwt = require("jsonwebtoken");
const jwksClient = require("jwks-rsa");

const region = process.env.COGNITO_REGION || "ap-south-1";
const userPoolId = process.env.COGNITO_USER_POOL_ID || "ap-south-1_c9Sn0pA9P";
const clientId = process.env.COGNITO_CLIENT_ID || "7ighhlcteb70bkinc0j50c43vp";

const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

const client = jwksClient({
  jwksUri: `${issuer}/.well-known/jwks.json`,
  cache: true,
  cacheMaxEntries: 5,
  cacheMaxAge: 10 * 60 * 1000,
  rateLimit: true,
  jwksRequestsPerMinute: 10,
});

function getKey(header, callback) {
  client.getSigningKey(header.kid, (err, key) => {
    if (err) {
      callback(err);
      return;
    }

    const signingKey = key.getPublicKey();
    callback(null, signingKey);
  });
}

function extractToken(rawToken) {
  if (!rawToken) return null;

  return rawToken.startsWith("Bearer ")
    ? rawToken.slice(7).trim()
    : rawToken.trim();
}

function verifyJwtToken(token) {
  const normalizedToken = extractToken(token);

  if (!normalizedToken) {
    return Promise.reject(new Error("No token"));
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Token verification timeout"));
    }, 5000); // 5 second timeout

    jwt.verify(
      normalizedToken,
      getKey,
      {
        issuer,
        audience: clientId,
      },
      (err, decoded) => {
        clearTimeout(timeout);

        if (err) {
          reject(err);
          return;
        }

        if (decoded?.token_use && decoded.token_use !== "id") {
          reject(new Error("Invalid token use"));
          return;
        }

        resolve(decoded);
      },
    );
  });
}

const verifyToken = async (req, res, next) => {
  try {
    const rawToken = req.headers.authorization;

    if (!rawToken) {
      return res.status(401).json({ message: "No token ❌" });
    }

    const decoded = await verifyJwtToken(rawToken);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid token ❌" });
  }
};

module.exports = {
  verifyToken,
  verifyJwtToken,
  issuer,
  clientId,
};
