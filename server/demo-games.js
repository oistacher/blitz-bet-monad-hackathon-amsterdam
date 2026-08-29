/**
 * Bundled games so the app has something to price when lichess.org is
 * unreachable (locked-down network, no token, offline demo). Every move here is
 * validated against chess.js at startup — see `loadDemoGame`.
 */
export const DEMO_GAMES = [
  {
    id: 'demo-immortal',
    name: 'The Immortal Game',
    event: 'London, 1851',
    speed: 'classical',
    initialClock: 300,
    increment: 3,
    white: { name: 'Anderssen', title: 'GM', rating: 2600 },
    black: { name: 'Kieseritzky', title: 'IM', rating: 2500 },
    pgn: '1.e4 e5 2.f4 exf4 3.Bc4 Qh4+ 4.Kf1 b5 5.Bxb5 Nf6 6.Nf3 Qh6 7.d3 Nh5 8.Nh4 Qg5 9.Nf5 c6 10.g4 Nf6 11.Rg1 cxb5 12.h4 Qg6 13.h5 Qg5 14.Qf3 Ng8 15.Bxf4 Qf6 16.Nc3 Bc5 17.Nd5 Qxb2 18.Bd6 Bxg1 19.e5 Qxa1+ 20.Ke2 Na6 21.Nxg7+ Kd8 22.Qf6+ Nxf6 23.Be7#',
  },
  {
    id: 'demo-opera',
    name: 'The Opera Game',
    event: 'Paris, 1858',
    speed: 'classical',
    initialClock: 300,
    increment: 3,
    white: { name: 'Morphy', title: 'GM', rating: 2690 },
    black: { name: 'Duke & Count', title: null, rating: 2300 },
    pgn: '1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8#',
  },
  {
    id: 'demo-evergreen',
    name: 'The Evergreen Game',
    event: 'Berlin, 1852',
    speed: 'classical',
    initialClock: 300,
    increment: 3,
    white: { name: 'Anderssen', title: 'GM', rating: 2600 },
    black: { name: 'Dufresne', title: 'IM', rating: 2450 },
    pgn: '1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.b4 Bxb4 5.c3 Ba5 6.d4 exd4 7.O-O d3 8.Qb3 Qf6 9.e5 Qg6 10.Re1 Nge7 11.Ba3 b5 12.Qxb5 Rb8 13.Qa4 Bb6 14.Nbd2 Bb7 15.Ne4 Qf5 16.Bxd3 Qh5 17.Nf6+ gxf6 18.exf6 Rg8 19.Rad1 Qxf3 20.Rxe7+ Nxe7 21.Qxd7+ Kxd7 22.Bf5+ Ke8 23.Bd7+ Kf8 24.Bxe7#',
  },
  {
    id: 'demo-kasparov',
    name: "Kasparov's Immortal",
    event: 'Wijk aan Zee, 1999',
    speed: 'classical',
    initialClock: 420,
    increment: 2,
    white: { name: 'Kasparov', title: 'GM', rating: 2812 },
    black: { name: 'Topalov', title: 'GM', rating: 2700 },
    pgn: '1.e4 d6 2.d4 Nf6 3.Nc3 g6 4.Be3 Bg7 5.Qd2 c6 6.f3 b5 7.Nge2 Nbd7 8.Bh6 Bxh6 9.Qxh6 Bb7 10.a3 e5 11.O-O-O Qe7 12.Kb1 a6 13.Nc1 O-O-O 14.Nb3 exd4 15.Rxd4 c5 16.Rd1 Nb6 17.g3 Kb8 18.Na5 Ba8 19.Bh3 d5 20.Qf4+ Ka7 21.Rhe1 d4 22.Nd5 Nbxd5 23.exd5 Qd6 24.Rxd4 cxd4 25.Re7+ Kb6 26.Qxd4+ Kxa5 27.b4+ Ka4 28.Qc3 Qxd5 29.Ra7 Bb7 30.Rxb7 Qc4 31.Qxf6 Kxa3 32.Qxa6+ Kxb4 33.c3+ Kxc3 34.Qa1+ Kd2 35.Qb2+ Kd1 36.Bf1 Rd2 37.Rd7 Rxd7 38.Bxc4 bxc4 39.Qxh8 Rd3 40.Qa8 c3 41.Qa4+ Ke1 42.f4 f5 43.Kc1 Rd2 44.Qa7',
  },
]

export const DEMO_INDEX = new Map(DEMO_GAMES.map((g) => [g.id, g]))
