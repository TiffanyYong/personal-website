/* Bridge table: original MIT-licensed implementation. Bot choices follow the
   beginner bidding / basic card-play ideas described by bridge-engine. */
(() => {
  'use strict';
  const seats = ['N', 'E', 'S', 'W'];
  const names = {N:'North', E:'East', S:'South', W:'West'};
  const suits = ['♣', '♦', '♥', '♠'];
  const strains = ['♣', '♦', '♥', '♠', 'NT'];
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let room = params.get('room');
  const hostRoom = params.get('host');
  let mode = room ? 'guest' : 'lobby';
  let peer = null, connection = null, game = null, view = null;
  let generation = 0, pending = false, boardNumber = 0, hostId = null, reconnectTimer = null, selectedLevel = null;
  let superseded = false;
  const replacedPeers = new Set();
  const HOST_KEY = 'bridge-host-v1';
  const hostKey = id => `bridge-host-v2:${id}`;
  const guestKey = id => `bridge-guest-v1:${id}`;
  function stored(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private browsing may disable storage. */ } }
  function validGame(value) {
    return value && Number.isInteger(value.board) && value.board > 0 && seats.includes(value.turn) &&
      ['auction','play','done'].includes(value.phase) && Array.isArray(value.auction) &&
      Array.isArray(value.trick) && Array.isArray(value.completed) &&
      seats.every(seat => Array.isArray(value.hands?.[seat]));
  }
  const index = seat => seats.indexOf(seat);
  const next = seat => seats[(index(seat) + 1) % 4];
  const partner = seat => seats[(index(seat) + 2) % 4];
  const side = seat => index(seat) % 2;
  const cardSuit = card => Math.floor(card / 13);
  const cardRank = card => card % 13 + 2;
  const cardText = card => `${['2','3','4','5','6','7','8','9','10','J','Q','K','A'][card % 13]}${suits[cardSuit(card)]}`;
  const isRedSuit = suit => suit === 1 || suit === 2;
  function suitOrder(trump) {
    const standard = [3,2,0,1];
    if (trump == null || trump === 4) return standard;
    const order = [trump], remaining = standard.filter(suit => suit !== trump);
    while (remaining.length) {
      const opposite = remaining.findIndex(suit => isRedSuit(suit) !== isRedSuit(order.at(-1)));
      order.push(remaining.splice(opposite < 0 ? 0 : opposite, 1)[0]);
    }
    return order;
  }
  const bidText = call => call.type === 'bid' ? `${call.level}${strains[call.strain]}` : ({pass:'Pass', double:'X', redouble:'XX'})[call.type];
  const bidRank = call => (call.level - 1) * 5 + call.strain;
  const lastBid = auction => [...auction].reverse().find(call => call.type === 'bid');
  const lastNonPass = auction => [...auction].reverse().find(call => call.type !== 'pass');
  const hcp = hand => hand.reduce((total, card) => total + Math.max(0, cardRank(card) - 10), 0);
  const counts = hand => [0,1,2,3].map(suit => hand.filter(card => cardSuit(card) === suit).length);
  const sorted = (hand, order) => [...hand].sort((a,b) => order.indexOf(cardSuit(a)) - order.indexOf(cardSuit(b)) || cardRank(b) - cardRank(a));
  const setError = (id, message) => {
    $(id).textContent = message;
    $(id).hidden = !message;
    if (id === 'game-error') {
      $('phone-game-error').textContent = message;
      $('phone-game-error').hidden = !message;
    }
  };

  function shuffledDeck() {
    const deck = Array.from({length:52}, (_, i) => i);
    for (let i = deck.length - 1; i > 0; i--) {
      const random = new Uint32Array(1); crypto.getRandomValues(random);
      const j = random[0] % (i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }
  function newBoard() {
    generation++;
    pending = false;
    selectedLevel = null;
    boardNumber++;
    const deck = shuffledDeck();
    const hands = {N:[], E:[], S:[], W:[]};
    deck.forEach((card, i) => hands[seats[i % 4]].push(card));
    game = {board:boardNumber, dealer:seats[(boardNumber - 1) % 4],
      vulnerable:[false,false], hands, auction:[], phase:'auction', turn:seats[(boardNumber - 1) % 4],
      trick:[], completed:[], tricks:[0,0], contract:null, declarer:null, dummy:null, result:null, chat:game?.chat || []};
    const vul = [0,1,2,3,1,2,3,0,2,3,0,1,3,0,1,2][(boardNumber - 1) % 16];
    game.vulnerable = [!!(vul & 1), !!(vul & 2)];
    sync();
  }
  function legalCalls(g) {
    const calls = [{type:'pass'}], bid = lastBid(g.auction), last = lastNonPass(g.auction);
    for (let level = 1; level <= 7; level++) for (let strain = 0; strain < 5; strain++) {
      const call = {type:'bid', level, strain};
      if (!bid || bidRank(call) > bidRank(bid)) calls.push(call);
    }
    if (bid && last?.type === 'bid' && side(g.turn) !== side(bid.seat)) calls.push({type:'double'});
    if (last?.type === 'double' && side(g.turn) === side(bid.seat)) calls.push({type:'redouble'});
    return calls;
  }
  function makeCall(call) {
    if (!game || game.phase !== 'auction' || !legalCalls(game).some(x => x.type === call.type && (x.type !== 'bid' || bidRank(x) === bidRank(call)))) return;
    game.auction.push({...call, seat:game.turn});
    const bid = lastBid(game.auction);
    const consecutive = [...game.auction].reverse().findIndex(x => x.type !== 'pass');
    if ((!bid && game.auction.length === 4 && consecutive === -1) || (bid && consecutive >= 3)) {
      if (!bid) { game.phase = 'done'; game.result = 'Passed out. No score.'; }
      else {
        const first = game.auction.find(x => x.type === 'bid' && x.strain === bid.strain && side(x.seat) === side(bid.seat));
        game.declarer = first.seat;
        game.dummy = partner(first.seat);
        game.contract = {...bid, doubled:lastNonPass(game.auction)?.type === 'double' ? 2 : lastNonPass(game.auction)?.type === 'redouble' ? 4 : 1};
        game.phase = 'play';
        game.turn = next(game.declarer);
      }
    } else game.turn = next(game.turn);
    sync();
  }
  function legalCards(g, seat) {
    const hand = g.hands[seat];
    if (!g.trick.length) return [...hand];
    const led = cardSuit(g.trick[0].card);
    const follow = hand.filter(card => cardSuit(card) === led);
    return follow.length ? follow : [...hand];
  }
  function effectiveCard(card, led, trump) {
    const suit = cardSuit(card);
    return (suit === trump ? 200 : suit === led ? 100 : 0) + cardRank(card);
  }
  function trickWinner(trick, trump) {
    const led = cardSuit(trick[0].card);
    return trick.reduce((best, play) => effectiveCard(play.card, led, trump) > effectiveCard(best.card, led, trump) ? play : best).seat;
  }
  function makePlay(card) {
    if (!game || game.phase !== 'play' || !legalCards(game, game.turn).includes(card)) return;
    const seat = game.turn;
    game.hands[seat].splice(game.hands[seat].indexOf(card), 1);
    game.trick.push({seat, card});
    if (game.trick.length === 4) {
      pending = true;
      sync();
      const current = generation;
      setTimeout(() => {
        if (current !== generation) return;
        completeTrick();
      }, 950);
    } else { game.turn = next(seat); sync(); }
  }
  function completeTrick() {
    if (!game || game.phase !== 'play' || game.trick.length !== 4) return;
    const winner = trickWinner(game.trick, game.contract.strain === 4 ? -1 : game.contract.strain);
    game.tricks[side(winner)]++;
    game.completed.push({plays:game.trick, winner});
    game.trick = [];
    game.turn = winner;
    pending = false;
    if (game.completed.length === 13) {
      game.phase = 'done';
      const won = game.tricks[side(game.declarer)];
      const points = duplicateScore(game.contract, won, game.vulnerable[side(game.declarer)]);
      game.result = `${names[game.declarer]} ${bidText(game.contract)}${game.contract.doubled === 2 ? ' doubled' : game.contract.doubled === 4 ? ' redoubled' : ''}: ${won} tricks (${won >= game.contract.level + 6 ? 'made' : 'down'}). ${points >= 0 ? '+' : ''}${side(game.declarer) === 0 ? points : -points} for North–South.`;
    }
    sync();
  }
  function duplicateScore(contract, won, vulnerable) {
    const need = contract.level + 6, d = contract.doubled;
    if (won < need) {
      const under = need - won;
      if (d === 1) return -under * (vulnerable ? 100 : 50);
      let penalty = vulnerable ? 200 + Math.max(0, under - 1) * 300 : 100 + Math.min(2, Math.max(0, under - 1)) * 200 + Math.max(0, under - 3) * 300;
      return -penalty * (d === 4 ? 2 : 1);
    }
    const per = contract.strain === 4 ? 30 : contract.strain >= 2 ? 30 : 20;
    const base = (contract.level * per + (contract.strain === 4 ? 10 : 0)) * d;
    let score = base + (base >= 100 ? vulnerable ? 500 : 300 : 50);
    if (contract.level === 6) score += vulnerable ? 750 : 500;
    if (contract.level === 7) score += vulnerable ? 1500 : 1000;
    if (d > 1) score += d === 2 ? 50 : 100;
    score += (won - need) * (d === 1 ? per : (vulnerable ? 200 : 100) * (d === 4 ? 2 : 1));
    return score;
  }
  function botBid(g) {
    const hand = g.hands[g.turn], points = hcp(hand), lengths = counts(hand), bid = lastBid(g.auction);
    const mine = g.auction.filter(x => x.type === 'bid' && x.seat === g.turn);
    if (mine.length || points < 6) return {type:'pass'};
    let choice;
    if (!bid) {
      if (points < 12) return {type:'pass'};
      const long = [3,2,1,0].find(s => lengths[s] >= 5);
      choice = {type:'bid', level:1, strain:long ?? (points >= 15 && points <= 17 && Math.max(...lengths) <= 5 ? 4 : lengths[1] >= lengths[0] ? 1 : 0)};
    } else if (side(bid.seat) === side(g.turn)) {
      if (points < 6) return {type:'pass'};
      if (bid.strain < 4 && lengths[bid.strain] >= 3) choice = {type:'bid', level:points >= 13 ? Math.max(4, bid.level + 1) : Math.max(2, bid.level + 1), strain:bid.strain};
      else if (points >= 10) choice = {type:'bid', level:Math.max(2, bid.level + 1), strain:4};
    } else if (points >= 15 && !g.auction.some(x => x.type === 'bid' && side(x.seat) === side(g.turn))) {
      const long = [3,2,1,0].find(s => lengths[s] >= 5);
      if (long !== undefined) choice = {type:'bid', level:bid.level, strain:long};
    }
    return choice && legalCalls(g).some(x => x.type === 'bid' && bidRank(x) === bidRank(choice)) ? choice : {type:'pass'};
  }
  function botCard(g) {
    const legal = legalCards(g, g.turn).sort((a,b) => cardRank(a) - cardRank(b));
    if (!g.trick.length) {
      const lengths = counts(g.hands[g.turn]);
      const suit = [3,2,1,0].sort((a,b) => lengths[b] - lengths[a])[0];
      return legal.find(card => cardSuit(card) === suit) ?? legal[0];
    }
    const trump = g.contract.strain === 4 ? -1 : g.contract.strain;
    const current = trickWinner(g.trick, trump);
    if (side(current) === side(g.turn)) return legal[0];
    const led = cardSuit(g.trick[0].card);
    const best = g.trick.find(play => play.seat === current).card;
    const winner = legal.find(card => effectiveCard(card, led, trump) > effectiveCard(best, led, trump));
    return winner ?? legal[0];
  }
  function controller(g, seat) {
    if (g.phase === 'auction') return seat;
    return seat === g.dummy ? g.declarer : seat;
  }
  function scheduleBot() {
    if (mode === 'guest' || !game || pending || game.phase === 'done') return;
    const who = controller(game, game.turn);
    if (who === 'S' || (who === 'N' && mode === 'host' && connection?.open)) return;
    const current = generation, phase = game.phase, turn = game.turn;
    pending = true;
    setTimeout(() => {
      if (current !== generation || game.phase !== phase || game.turn !== turn) return;
      pending = false;
      phase === 'auction' ? makeCall(botBid(game)) : makePlay(botCard(game));
    }, 500);
  }
  function projected(g, recipient) {
    if (g.phase === 'done') {
      const hands = Object.fromEntries(seats.map(seat => [seat, [...g.hands[seat]]]));
      for (const trick of g.completed) for (const play of trick.plays) hands[play.seat].push(play.card);
      for (const play of g.trick) hands[play.seat].push(play.card);
      return {...g, hands};
    }
    const visible = new Set([recipient]);
    if (g.phase !== 'auction' && g.trick.length + g.completed.length > 0) {
      visible.add(g.dummy);
      if (recipient === g.dummy) visible.add(g.declarer);
    }
    return {...g, hands:Object.fromEntries(seats.map(seat => [seat, visible.has(seat) ? g.hands[seat] : Array(g.hands[seat].length).fill(null)]))};
  }
  function sync() {
    if (!game) return;
    if (mode === 'host' && hostId) save(hostKey(hostId), {game});
    view = projected(game, 'S');
    render();
    if (connection?.open) connection.send({type:'state', game:projected(game, 'N'), pending});
    scheduleBot();
  }
  function showGame() { $('lobby').hidden = true; $('game').hidden = false; $('header-controls').hidden = false; }
  function renderCards(seat, g, localSeat) {
    const el = $('hand-' + seat.toLowerCase());
    const canPlay = !pending && (mode !== 'guest' || connection?.open) && g.phase === 'play' && g.turn === seat && controller(g, seat) === localSeat;
    const known = g.hands[seat].some(card => card !== null);
    const order = suitOrder(g.contract?.strain);
    const cards = known ? sorted(g.hands[seat], order) : g.hands[seat];
    const botSeat = mode === 'solo' ? seat !== 'S' : seat === 'E' || seat === 'W';
    const dummy = known && (g.phase === 'done' || (botSeat && seat === g.dummy && g.phase === 'play' && (g.trick.length > 0 || g.completed.length > 0)));
    const legal = canPlay ? new Set(legalCards(g, seat)) : null;
    el.classList.toggle('active', g.turn === seat && g.phase !== 'done');
    el.classList.toggle('dummy', dummy);
    el.innerHTML = `<div class="hand-title"><span>${names[seat]}</span></div><div class="cards"></div>`;
    const container = el.querySelector('.cards');
    if (!known && cards.length) { const back = document.createElement('span'); back.className = 'back'; back.setAttribute('aria-label','Hidden hand'); container.append(back); return; }
    function cardButton(card, i) {
      const button = document.createElement('button');
      button.className = `card ${isRedSuit(cardSuit(card)) ? 'red' : 'black'}`;
      const rank = document.createElement('span'); rank.className = 'card-rank'; rank.textContent = cardText(card).slice(0, -1);
      const suit = document.createElement('span'); suit.className = 'card-suit'; suit.textContent = suits[cardSuit(card)];
      button.append(rank, suit);
      const fan = matchMedia('(max-width: 550px)').matches;
      button.style.setProperty('--tilt', `${(i - (cards.length - 1) / 2) * (fan ? 1.5 : 1.1)}deg`);
      button.style.setProperty('--drop', `${Math.abs(i - (cards.length - 1) / 2) * (fan ? 2.4 : 1.5)}px`);
      const playable = legal?.has(card) || false;
      button.disabled = !playable;
      if (playable) button.classList.add('playable');
      else if (canPlay) button.classList.add('unplayable');
      button.setAttribute('aria-label',`${names[seat]} play ${cardText(card)}`);
      if (playable) button.onclick = () => act({type:'play', card});
      return button;
    }
    if (dummy) {
      for (const suit of order) {
        const stack = document.createElement('div'); stack.className = 'suit-stack';
        const group = cards.filter(card => cardSuit(card) === suit);
        container.append(stack);
        if (!group.length) {
          const voidMark = document.createElement('span');
          voidMark.className = `void-mark ${isRedSuit(suit) ? 'red' : 'black'}`;
          voidMark.textContent = suits[suit]; stack.append(voidMark);
          continue;
        }
        const vertical = seat === 'N' || seat === 'S';
        const phone = matchMedia('(max-width: 550px)').matches;
        const cardSize = vertical ? 58 : 48;
        const available = vertical ? stack.clientHeight : stack.clientWidth;
        const step = group.length > 1 ? Math.max(4, ((available || cardSize + 48) - cardSize) / (group.length - 1)) : 0;
        group.forEach((card, i) => {
          const button = cardButton(card, i);
          if (!phone) {
            if (vertical) button.style.top = `${i * step}px`;
            else button.style.left = `${i * step}px`;
          }
          stack.append(button);
        });
      }
      return;
    }
    for (let i = 0; i < cards.length; i++) {
      container.append(cardButton(cards[i], i));
    }
    if (seat === 'W' || seat === 'E') {
      const height = matchMedia('(max-width: 550px)').matches ? 52 : 62;
      const available = container.clientHeight;
      if (available && cards.length > 1) {
        const step = Math.max(8, (available - height) / (cards.length - 1));
        [...container.children].forEach((card, i) => { if (i) card.style.marginTop = `${step - height}px`; });
      }
    }
  }
  function renderAuction(g, localSeat) {
    const el = $('auction'); el.replaceChildren();
    for (const seat of seats) { const cell = document.createElement('div'); cell.className='heading'; cell.textContent=seat; el.append(cell); }
    const visible = matchMedia('(max-width: 550px)').matches ? g.auction : g.auction.slice(-16);
    for (let i=0; i < index(visible[0]?.seat || g.dealer); i++) el.append(document.createElement('div'));
    for (const call of visible) { const cell = document.createElement('div'); cell.textContent = bidText(call); if (call.seat === localSeat) cell.className='my-call'; el.append(cell); }
    el.scrollTop = el.scrollHeight;
    const yourTurn = g.phase === 'auction' && g.turn === localSeat && !pending && (mode !== 'guest' || connection?.open);
    $('bidding').hidden = !yourTurn;
    if (!yourTurn) return;
    const calls = legalCalls(g), grid = $('bid-grid'); grid.replaceChildren();
    const possibleLevels = [...new Set(calls.filter(x => x.type === 'bid').map(x => x.level))];
    if (!possibleLevels.includes(selectedLevel)) selectedLevel = possibleLevels[0] || null;
    const levels = document.createElement('div'); levels.className = 'bid-levels';
    for (let level=1; level<=7; level++) {
      const button = document.createElement('button'); button.textContent = level;
      button.disabled = !possibleLevels.includes(level);
      button.classList.toggle('selected', selectedLevel === level);
      button.onclick = () => { selectedLevel = level; renderAuction(g, localSeat); };
      levels.append(button);
    }
    const bidSuits = document.createElement('div'); bidSuits.className = 'bid-strains';
    for (let strain=0; strain<5; strain++) {
      const button = document.createElement('button'); button.textContent = strains[strain];
      button.disabled = !calls.some(x => x.type === 'bid' && x.level === selectedLevel && x.strain === strain);
      button.onclick = () => act({type:'call', call:{type:'bid', level:selectedLevel, strain}});
      bidSuits.append(button);
    }
    grid.append(levels, bidSuits);
    $('double').disabled = !calls.some(x => x.type === 'double');
    $('redouble').disabled = !calls.some(x => x.type === 'redouble');
  }
  function render() {
    const g = view; if (!g) return;
    showGame();
    const localSeat = mode === 'guest' ? 'N' : 'S';
    $('game').setAttribute('data-phase', g.phase);
    $('game').setAttribute('data-local-seat', localSeat);
    $('compact-result').textContent = g.result || '';
    $('compact-result').hidden = g.phase !== 'done';
    $('chat-panel').hidden = mode === 'solo';
    $('contract-label').textContent = g.contract ? `${bidText(g.contract)}${g.contract.doubled === 2 ? ' X' : g.contract.doubled === 4 ? ' XX' : ''} by ${g.declarer}` : 'Auction';
    $('ns-tricks').textContent = g.tricks[0];
    $('ew-tricks').textContent = g.tricks[1];
    $('status').textContent = g.phase === 'done' ? g.result : g.phase === 'auction' ? `${names[g.turn]} to bid` : `${names[g.turn]} to play${g.turn === g.dummy ? ` (controlled by ${names[g.declarer]})` : ''}`;
    for (const seat of seats) renderCards(seat, g, localSeat);
    const trick = $('trick'); trick.replaceChildren();
    for (const play of g.trick) { const card = document.createElement('div'); card.className = `card played ${play.seat} ${[1,2].includes(cardSuit(play.card)) ? 'red' : 'black'}`; card.textContent=cardText(play.card); card.title=names[play.seat]; trick.append(card); }
    renderAuction(g, localSeat);
    renderChat(g, localSeat);
    $('result').textContent = g.result || `Vul: ${g.vulnerable[0] ? 'N–S' : ''}${g.vulnerable[0] && g.vulnerable[1] ? ' & ' : ''}${g.vulnerable[1] ? 'E–W' : ''}${!g.vulnerable[0] && !g.vulnerable[1] ? 'None' : ''}`;
    $('new-deal').disabled = mode === 'guest' && !connection?.open;
  }
  function renderChat(g, localSeat) {
    const messages = $('chat-messages'); messages.replaceChildren();
    for (const item of g.chat || []) {
      const line = document.createElement('p');
      line.className = item.seat === localSeat ? 'mine' : '';
      line.textContent = `${item.seat === localSeat ? 'You' : names[item.seat]}: ${item.text}`;
      messages.append(line);
    }
    messages.scrollTop = messages.scrollHeight;
    $('chat-input').disabled = mode === 'guest' && !connection?.open;
  }
  function addMessage(seat, text) {
    if (!game || !['N','S'].includes(seat) || typeof text !== 'string') return;
    const clean = text.trim().slice(0, 300);
    if (!clean) return;
    game.chat ||= [];
    game.chat.push({seat, text:clean});
    game.chat = game.chat.slice(-30);
    sync();
  }
  function act(message) {
    if (mode === 'guest') { if (connection?.open) connection.send(message); return; }
    if (message.type === 'chat') { addMessage(message.from || 'S', message.text); return; }
    if (!game || pending) return;
    const source = message.from || 'S';
    if (message.type === 'call' && game.phase === 'auction' && game.turn === source) makeCall(message.call);
    if (message.type === 'play' && game.phase === 'play' && controller(game, game.turn) === source) makePlay(message.card);
    if (message.type === 'new' && (source === 'S' || source === 'N')) newBoard();
  }
  function activateConnection(conn) {
    const previous = connection;
    connection = conn;
    if (previous && previous !== conn) {
      const anotherGuest = mode === 'host' && previous.peer && conn.peer && previous.peer !== conn.peer;
      if (anotherGuest) replacedPeers.add(previous.peer);
      if (anotherGuest && previous.open) {
        try { previous.send({type:'replaced'}); } catch { /* The older channel may already be stale. */ }
        setTimeout(() => previous.close(), 200);
      } else previous.close();
    }
  }
  function wireConnection(conn) {
    if (mode === 'host' && conn.peer && replacedPeers.has(conn.peer)) {
      const reject = () => { try { conn.send({type:'replaced'}); } catch { /* The channel may have closed. */ } setTimeout(() => conn.close(), 200); };
      if (conn.open) reject(); else conn.on('open', reject);
      return;
    }
    if (mode !== 'host' || !connection?.open) activateConnection(conn);
    conn.on('open', () => { if (mode === 'host' && connection !== conn) activateConnection(conn); if (connection !== conn) return; setError('lobby-error',''); setError('game-error',''); if (mode === 'host') { $('connection-status').textContent='Partner connected.'; if (game) sync(); else newBoard(); } else { $('connection-status').textContent='Connected.'; } });
    conn.on('data', data => {
      if (connection !== conn) return;
      if (!data || typeof data !== 'object') return;
      if (mode === 'guest') {
        if (data.type === 'replaced') {
          superseded = true;
          setError(view ? 'game-error' : 'lobby-error','This seat is open in another tab or device.');
          connection = null;
          conn.close();
        } else if (data.type === 'state' && validGame(data.game)) { view = data.game; pending = data.pending; save(guestKey(room), view); setError('game-error',''); render(); }
      }
      else if (mode === 'host' && ['call','play','new','chat'].includes(data.type)) act({...data, from:'N'});
    });
    conn.on('close', () => { if (connection !== conn) return; connection = null; if (mode === 'host') { $('connection-status').textContent='Partner disconnected. Waiting for them to reconnect…'; setError('game-error','Partner offline. Waiting…'); } else if (!superseded) { setError(view ? 'game-error' : 'lobby-error','Reconnecting…'); render(); scheduleGuestReconnect(); } });
    conn.on('error', () => { if (connection !== conn) return; setError(view ? 'game-error' : 'lobby-error','Reconnecting…'); if (mode === 'guest') { connection = null; conn.close(); scheduleGuestReconnect(); } });
  }
  function scheduleGuestReconnect() {
    if (mode !== 'guest' || superseded || reconnectTimer || connection?.open) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (connection?.open) return;
      if (peer?.open) connectGuest();
      else { if (peer?.disconnected) peer.reconnect(); scheduleGuestReconnect(); }
    }, 2000);
  }
  function connectGuest() {
    if (superseded || !peer?.open || connection?.open) return;
    const conn = peer.connect(room, {reliable:true});
    wireConnection(conn);
    setTimeout(() => { if (connection === conn && !conn.open) { connection = null; conn.close(); scheduleGuestReconnect(); } }, 10000);
  }
  function createTable(savedId = null, restoredGame = null) {
    if (!window.Peer) { setError('lobby-error','Connection library did not load. Check your internet connection and retry.'); return; }
    mode = 'host';
    replacedPeers.clear();
    game = null; view = null; boardNumber = 0; hostId = null; generation++;
    $('create').disabled = true; $('solo').disabled = true;
    peer = savedId ? new Peer(savedId) : new Peer();
    const currentPeer = peer;
    peer.on('open', id => {
      if (peer !== currentPeer || mode !== 'host') return;
      hostId = id;
      if (validGame(restoredGame)) { game = restoredGame; game.chat ||= []; boardNumber = game.board; generation++; }
      save(hostKey(id), {game});
      const hostUrl = new URL(location.href);
      hostUrl.search = '';
      hostUrl.searchParams.set('host', id);
      history[savedId ? 'replaceState' : 'pushState'](null, '', hostUrl);
      const inviteUrl = new URL(hostUrl);
      inviteUrl.searchParams.delete('host');
      inviteUrl.searchParams.set('room', id);
      $('invite-link').value = inviteUrl.href; $('invite').hidden = false;
      $('connection-status').textContent = 'Waiting for your partner to join…';
      if (game?.phase === 'play' && game.trick.length === 4) completeTrick();
      else if (game) sync();
    });
    peer.on('connection', wireConnection);
    peer.on('disconnected', () => { if (!currentPeer.destroyed && peer === currentPeer) setTimeout(() => { if (!currentPeer.destroyed && peer === currentPeer) currentPeer.reconnect(); }, 1500); });
    peer.on('error', error => {
      if (peer !== currentPeer || mode !== 'host') return;
      if (savedId && error.type === 'unavailable-id') {
        setError(game ? 'game-error' : 'lobby-error','Reconnecting…');
        currentPeer.destroy();
        setTimeout(() => { if (peer === currentPeer && mode === 'host') createTable(savedId, restoredGame); }, 2500);
      } else { setError(game ? 'game-error' : 'lobby-error',`Connection failed: ${error.message}`); $('create').disabled=false; }
    });
  }
  function joinTable(id) {
    if (!window.Peer) { setError('lobby-error','Connection library did not load. Check your internet connection and reload.'); return; }
    mode = 'guest';
    superseded = false;
    $('create').hidden=true; $('solo').hidden=true;
    $('lobby').querySelector('h1').textContent='Joining your partner…';
    const previous = stored(guestKey(id));
    if (validGame(previous)) { view = previous; render(); setError('game-error','Reconnecting…'); }
    peer = new Peer();
    const currentPeer = peer;
    peer.on('open', connectGuest);
    peer.on('disconnected', () => { setTimeout(() => { if (!superseded && !currentPeer.destroyed && peer === currentPeer) currentPeer.reconnect(); }, 1500); });
    peer.on('error', () => { if (peer !== currentPeer || mode !== 'guest' || superseded) return; setError(view ? 'game-error' : 'lobby-error','Reconnecting…'); scheduleGuestReconnect(); });
  }
  function showLobby() {
    generation++;
    mode = 'lobby';
    const oldConnection = connection; connection = null; oldConnection?.close();
    const oldPeer = peer; peer = null; oldPeer?.destroy();
    game = null; view = null; pending = false;
    $('game').hidden = true; $('lobby').hidden = false; $('invite').hidden = true; $('header-controls').hidden = true;
    $('create').disabled = false; $('create').hidden = false;
    $('solo').disabled = false; $('solo').hidden = false;
    $('lobby').querySelector('h1').textContent = 'Bridge';
    document.documentElement.classList.remove('joining-room');
    history.pushState(null, '', location.pathname);
    setError('lobby-error',''); setError('game-error','');
  }
  $('create').onclick = () => createTable();
  $('solo').onclick = () => { mode='solo'; game=null; boardNumber=0; generation++; newBoard(); };
  $('back').onclick = showLobby;
  $('chat-form').onsubmit = event => { event.preventDefault(); const input=$('chat-input'); const message=input.value.trim(); if (message) { act({type:'chat',text:message}); input.value=''; } };
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText($('invite-link').value); $('copy').textContent='Copied'; } catch { $('invite-link').select(); document.execCommand('copy'); $('copy').textContent='Copied'; } };
  $('new-deal').onclick = () => act({type:'new'});
  window.addEventListener?.('popstate', () => location.reload());
  document.querySelectorAll('[data-call]').forEach(button => button.onclick = () => act({type:'call', call:{type:button.dataset.call}}));
  window.addEventListener?.('resize', () => { if (view) render(); });
  if (room) joinTable(room);
  else if (hostRoom) {
    const previous = stored(hostKey(hostRoom)) || (stored(HOST_KEY)?.roomId === hostRoom ? {game:stored(HOST_KEY).game} : null);
    if (previous && (previous.game == null || validGame(previous.game))) createTable(hostRoom, previous.game);
    else { room = hostRoom; joinTable(room); }
  }
})();
