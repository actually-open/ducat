// The Apple developer team that signs the iPhone app is not kept in the repository. Set
// APPLE_TEAM_ID in the environment or in mobile/.env.local before `expo prebuild`; without it
// the Xcode project is generated with no team, and one is chosen in Xcode or passed to xcodebuild.
module.exports = ({ config }) => {
  const appleTeamId = process.env.APPLE_TEAM_ID;
  return appleTeamId ? { ...config, ios: { ...config.ios, appleTeamId } } : config;
};
