const Innings = require('../models/Innings');
const DEMO_TEAMS = require('../config/demoTeams');

function makeInningsData(match, inningsNumber, cycleNumber = match.cycleNumber) {
  const battingTeam = inningsNumber === 1 ? match.teamA : match.teamB;
  const bowlingTeam = inningsNumber === 1 ? match.teamB : match.teamA;
  const battingRoster = DEMO_TEAMS.find((team) => team.shortName === battingTeam.shortName);
  const bowlingRoster = DEMO_TEAMS.find((team) => team.shortName === bowlingTeam.shortName);
  if (!battingRoster || !bowlingRoster) {
    throw new Error(`No demo roster configured for ${battingTeam.shortName} or ${bowlingTeam.shortName}`);
  }

  return {
    matchId: match.matchId,
    inningsNumber,
    cycleNumber,
    battingTeam: battingTeam.shortName,
    bowlingTeam: bowlingTeam.shortName,
    battingOrder: [...battingRoster.players],
    bowlingOrder: [...bowlingRoster.players],
    onStrike: battingRoster.players[0],
    offStrike: battingRoster.players[1],
    nextBatterIndex: 2,
    currentBowler: bowlingRoster.players[0],
    status: 'live'
  };
}

async function findInnings(matchId, cycleNumber, inningsNumber, session) {
  let query = Innings.findOne({ matchId, cycleNumber, inningsNumber });
  if (session) query = query.session(session);
  return query;
}

async function createInnings(match, inningsNumber, cycleNumber = match.cycleNumber, session) {
  const data = makeInningsData(match, inningsNumber, cycleNumber);
  const options = session ? { session } : undefined;
  const [innings] = await Innings.create([data], options);
  return innings;
}

async function ensureActiveInnings(match) {
  const existing = await findInnings(
    match.matchId, match.cycleNumber, match.currentInnings
  );
  if (existing) return existing;

  try {
    return await createInnings(match, match.currentInnings);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const createdByAnotherInstance = await findInnings(
      match.matchId, match.cycleNumber, match.currentInnings
    );
    if (!createdByAnotherInstance) throw error;
    return createdByAnotherInstance;
  }
}

async function createNextInnings(match, session) {
  if (match.currentInnings === 1) {
    match.currentInnings = 2;
    match.battingTeam = match.teamB.shortName;
    match.bowlingTeam = match.teamA.shortName;
    await createInnings(match, 2, match.cycleNumber, session);
    return;
  }

  match.cycleNumber += 1;
  match.currentInnings = 1;
  match.battingTeam = match.teamA.shortName;
  match.bowlingTeam = match.teamB.shortName;
  match.status = 'live';
  await createInnings(match, 1, match.cycleNumber, session);
}

module.exports = {
  makeInningsData,
  findInnings,
  createInnings,
  ensureActiveInnings,
  createNextInnings
};
