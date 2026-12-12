const config = require("./config");
const app = require("./app");

const PORT = Number(process.env.PORT || config.port || 4000);

app.locals.dbReady
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Wolde Driving School API listening on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Database initialization failed:", err);
    process.exit(1);
  });

