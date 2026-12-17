export type configuration = {
  influx: {
    host: string;
    port: string;
    token: string;
    org: string;
    bucket: string;
  };
  googlePlay: {
    serviceAccountJson: string;
    credentialsPath: string;
  };
  github: {
    token: string;
  };
};

export const config: configuration = {
  influx: {
    host: process.env.INFLUX_HOST || "localhost",
    port: process.env.INFLUX_PORT || "8086",
    token: process.env.INFLUX_TOKEN || "",
    org: process.env.INFLUX_ORG || "my-org",
    bucket: process.env.INFLUX_BUCKET || "my-bucket",
  },
  googlePlay: {
    serviceAccountJson: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "",
    credentialsPath: process.env.GOOGLE_APPLICATION_CREDENTIALS || "",
  },
  github: {
    token: process.env.GITHUB_TOKEN || "",
  },
};

console.info("---");
console.info("Configuration applied from environment variables");
console.dir({
  influx: {
    ...config.influx,
    token: config.influx.token ? "[redacted]" : "",
  },
  googlePlay: {
    serviceAccountJson: config.googlePlay.serviceAccountJson
      ? "[redacted]"
      : "",
    credentialsPath: config.googlePlay.credentialsPath,
  },
  github: {
    token: config.github.token ? "[redacted]" : "",
  },
});
console.info("---");

export function checkConfig() {
  if (config.influx.token === "") {
    console.warn(
      "Warning: InfluxDB token is not set. Please set the INFLUX_TOKEN environment variable.",
    );
  }
  if (
    config.googlePlay.serviceAccountJson === "" &&
    config.googlePlay.credentialsPath === ""
  ) {
    console.warn(
      "Warning: Google Play service account credentials are not set. Set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS to enable Play Store version fetching.",
    );
  }
}
