import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import pg from 'pg';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { AccessToken } from 'livekit-server-sdk';

const { Pool } = pg;
const required = ['DATABASE_URL', 'NEON_AUTH_JWKS_URL', 'OWNER_BOOTSTRAP_EMAIL'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing ${key}`);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: true } });
const jwks = createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
app.use(cors({ origin: allowedOrigins.length ? allowedOrigins : false, methods: ['GET','POST','PUT'], allowedHeaders: ['Authorization','Content-Type'] }));

app.post('/api/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature = req.headers['x-razorpay-signature'];
  const eventId = req.headers['x-razorpay-event-id'];
  if (!secret) return res.status(503).json({ error: 'Razorpay webhook is not configured' });
  const expected = createHmac('sha256', secret).update(req.body).digest('hex');
  if (!validHexSignature(expected, signature)) return res.status(400).json({ error: 'Invalid webhook signature' });
  try {
    const payload = JSON.parse(req.body.toString('utf8'));
    const eventType = String(payload.event || 'unknown');
    if (!eventId) return res.status(400).json({ error: 'Webhook event ID missing' });
    if (!['order.paid', 'payment.captured'].includes(eventType)) return res.status(200).json({ status: 'ignored' });
    const payment = payload.payload?.payment?.entity;
    if (!payment?.order_id || !payment?.id || payment.status !== 'captured') {
      return res.status(200).json({ status: 'not_captured' });
    }
    const result = await settleRazorpayPayment({
      orderId: payment.order_id,
      paymentId: payment.id,
      amountMinor: payment.amount,
      eventId,
      eventType
    });
    return res.status(200).json(result);
  } catch (error) {
    console.error('Razorpay webhook processing failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
});

app.use(express.json({ limit: '32kb' }));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/auth/', rateLimit({ windowMs: 15 * 60_000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false }));

async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Bearer token required' });
    const verifyOptions = {};
    if (process.env.NEON_AUTH_ISSUER) verifyOptions.issuer = process.env.NEON_AUTH_ISSUER;
    if (process.env.NEON_AUTH_AUDIENCE) verifyOptions.audience = process.env.NEON_AUTH_AUDIENCE;
    const { payload } = await jwtVerify(token, jwks, verifyOptions);
    if (!payload.sub) return res.status(401).json({ error: 'Invalid session subject' });
    req.identity = { subject: String(payload.sub), email: String(payload.email || '').toLowerCase(), emailVerified: payload.email_verified === true || payload.emailVerified === true };
    next();
  } catch { res.status(401).json({ error: 'Invalid or expired session' }); }
}

async function loadUser(client, identity) {
  const q = await client.query(`SELECT u.id,u.email,u.status,r.role_key,
    CASE WHEN r.role_key='main_owner' THEN 2147483647 ELSE 0 END AS vip_level
    FROM app_users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN app_roles r ON r.id=ur.role_id
    WHERE u.auth_provider='neon_auth' AND u.auth_subject=$1`, [identity.subject]);
  return q.rows[0] || null;
}

async function requireAppUser(req, res, next) {
  const client = await pool.connect();
  try {
    let user = await loadUser(client, req.identity);
    if (!user && req.identity.emailVerified && req.identity.email) {
      await client.query('BEGIN');
      const created = await client.query(`INSERT INTO app_users(auth_provider,auth_subject,email,status)
        VALUES ('neon_auth',$1,$2,'active') ON CONFLICT (auth_subject) DO UPDATE SET email=EXCLUDED.email,updated_at=now() RETURNING id`,
        [req.identity.subject, req.identity.email]);
      await client.query('INSERT INTO user_roles(user_id,role_id) VALUES ($1,4) ON CONFLICT DO NOTHING',[created.rows[0].id]);
      await client.query('INSERT INTO user_profiles(user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',[created.rows[0].id]);
      await client.query('INSERT INTO wallets(user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',[created.rows[0].id]);
      await client.query('COMMIT');
      user = await loadUser(client, req.identity);
    }
    if (!user) return res.status(403).json({error:'Verified account required'});
    if (user.status !== 'active') return res.status(403).json({error:'Account is not active'});
    const activeBan = await client.query(`SELECT reason,ends_at FROM user_bans WHERE user_id=$1 AND revoked_at IS NULL AND (ends_at IS NULL OR ends_at>now()) ORDER BY created_at DESC LIMIT 1`,[user.id]);
    if (activeBan.rowCount) return res.status(403).json({error:'Account is banned',reason:activeBan.rows[0].reason,endsAt:activeBan.rows[0].ends_at});
    req.appUser = user;
    next();
  } catch (e) {
    await client.query('ROLLBACK').catch(()=>{});
    console.error(e);
    res.status(500).json({error:'Unable to provision app profile'});
  } finally { client.release(); }
}

app.post('/api/auth/token', async (req,res) => {
  const email=String(req.body?.email||'').trim().toLowerCase();
  const password=String(req.body?.password||'');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8 || password.length>256)
    return res.status(400).json({error:'Valid email and password required'});
  const authBase=process.env.NEON_AUTH_URL || 'https://ep-soft-meadow-br38jpnz.neonauth.c-6.ap-southeast-1.aws.neon.tech/voice_king/auth';
  try {
    const login=await fetch(authBase+'/sign-in/email',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://voiceking.app'},body:JSON.stringify({email,password})});
    const loginData=await login.json().catch(()=>({}));
    if (!login.ok) return res.status(login.status===401?401:400).json({error:loginData.message||loginData.error||'Neon sign-in failed'});
    const setCookies=typeof login.headers.getSetCookie==='function' ? login.headers.getSetCookie() : [login.headers.get('set-cookie')||''];
    const cookies=setCookies.map(v=>v.split(';')[0].trim()).filter(v=>v.includes('='));
    if (!cookies.length) return res.status(502).json({error:'Neon sign-in did not return a session cookie'});
    // Neon Managed Better Auth exposes the session JWT on GET /get-session
    // via the Set-Auth-Jwt response header. This works without enabling the
    // separate Better Auth JWT plugin (/token).
    const sessionResponse=await fetch(authBase+'/get-session',{method:'GET',headers:{'Origin':'https://voiceking.app','Cookie':cookies.join('; ')}});
    const sessionData=await sessionResponse.json().catch(()=>({}));
    const jwt=sessionResponse.headers.get('set-auth-jwt') || sessionData?.session?.token || sessionData?.token;
    if (!sessionResponse.ok || !jwt) {
      console.error('Neon session exchange rejected:',JSON.stringify({status:sessionResponse.status,hasCookie:true,hasJwtHeader:!!sessionResponse.headers.get('set-auth-jwt')}));
      return res.status(502).json({error:'Neon session token exchange failed. Please try signing in again.'});
    }
    res.set('Cache-Control','no-store').json({token:jwt});
  } catch (error) {
    console.error('Neon auth exchange failed:',error?.message||'unknown error');
    res.status(502).json({error:'Neon authentication service temporarily unavailable'});
  }
});


async function settleRazorpayPayment({ orderId, paymentId, amountMinor, eventId, eventType }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (eventId) {
      const seen = await client.query(
        'INSERT INTO payment_webhook_events(event_id,event_type) VALUES($1,$2) ON CONFLICT(event_id) DO NOTHING RETURNING event_id',
        [eventId, eventType || 'unknown']
      );
      if (!seen.rowCount) { await client.query('COMMIT'); return { status: 'duplicate_event' }; }
    }
    const found = await client.query(
      "SELECT * FROM payment_orders WHERE provider='razorpay' AND provider_order_id=$1 FOR UPDATE",
      [orderId]
    );
    const order = found.rows[0];
    if (!order) throw new Error('Payment order not found');
    if (Number(order.amount_minor_units) !== Number(amountMinor)) throw new Error('Payment amount mismatch');
    if (order.status === 'paid') {
      if (order.provider_payment_id && order.provider_payment_id !== paymentId) throw new Error('Order already paid with another payment');
      await client.query('COMMIT');
      return { status: 'already_paid' };
    }
    if (order.provider_payment_id && order.provider_payment_id !== paymentId) throw new Error('Payment ID mismatch');
    await client.query(
      "UPDATE payment_orders SET status='paid',provider_payment_id=$1,verified_at=now() WHERE id=$2",
      [paymentId, order.id]
    );
    await client.query(
      'INSERT INTO wallets(user_id,coin_balance) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET coin_balance=wallets.coin_balance+EXCLUDED.coin_balance,updated_at=now()',
      [order.user_id, order.coins_to_credit]
    );
    await client.query(
      "INSERT INTO coin_transactions(user_id,amount,transaction_type,reference_id,idempotency_key,metadata) VALUES($1,$2,'purchase',$3,$4,$5::jsonb) ON CONFLICT(idempotency_key) DO NOTHING",
      [order.user_id, order.coins_to_credit, order.id, 'razorpay:' + paymentId, JSON.stringify({ provider: 'razorpay', order_id: orderId, payment_id: paymentId, amount_minor_units: amountMinor })]
    );
    await client.query('COMMIT');
    return { status: 'paid', coinsCredited: Number(order.coins_to_credit) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function validHexSignature(expected, received) {
  if (typeof received !== 'string' || !/^[a-f0-9]{64}$/i.test(received)) return false;
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(received, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

app.get('/health', async (_req,res)=>{ try { await pool.query('SELECT 1'); res.json({service:'VOICE KING API',status:'online',database:'connected'}); } catch { res.status(503).json({service:'VOICE KING API',status:'degraded',database:'unavailable'}); } });
app.post('/api/bootstrap/owner', auth, async (req,res) => {
  if (!req.identity.emailVerified || req.identity.email !== process.env.OWNER_BOOTSTRAP_EMAIL.toLowerCase()) return res.status(403).json({error:'Verified owner email required'});
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(9012027)');
    const claim = await client.query('SELECT email,claimed_by FROM owner_bootstrap_claims WHERE email=$1 FOR UPDATE', [process.env.OWNER_BOOTSTRAP_EMAIL.toLowerCase()]);
    if (!claim.rowCount || claim.rows[0].claimed_by) { await client.query('ROLLBACK'); return res.status(409).json({error:'Owner bootstrap already claimed or not configured'}); }
    const user = await client.query(`INSERT INTO app_users(auth_provider,auth_subject,email,status)
      VALUES ('neon_auth',$1,$2,'active') ON CONFLICT (auth_subject) DO UPDATE SET email=EXCLUDED.email, status='active', updated_at=now() RETURNING id`, [req.identity.subject, req.identity.email]);
    await client.query("INSERT INTO user_roles(user_id,role_id) VALUES ($1,1) ON CONFLICT DO NOTHING", [user.rows[0].id]);
    await client.query('INSERT INTO owner_entitlements(user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.rows[0].id]);
    await client.query('UPDATE owner_bootstrap_claims SET claimed_by=$1,claimed_at=now() WHERE email=$2', [user.rows[0].id, req.identity.email]);
    await client.query('COMMIT');
    res.status(201).json({status:'owner_claimed',vip_level:'MAX'});
  } catch (e) { await client.query('ROLLBACK'); console.error(e); res.status(500).json({error:'Owner bootstrap failed'}); }
  finally { client.release(); }
});

app.get('/api/me', auth, requireAppUser, async (req,res) => {
  const client = await pool.connect();
  try {
    const user = await loadUser(client, req.identity);
    const grants = user.role_key === 'main_owner' ? ['*'] : (await client.query(`SELECT p.permission_key FROM user_roles ur JOIN app_roles r ON r.id=ur.role_id JOIN co_owner_seats s ON s.user_id=ur.user_id JOIN co_owner_permission_grants g ON g.seat_no=s.seat_no JOIN app_permissions p ON p.id=g.permission_id WHERE ur.user_id=$1 AND r.role_key='co_owner'`,[user.id])).rows.map(x=>x.permission_key);
    const extra = await client.query(`SELECT p.display_name,p.avatar_url,p.bio,p.language_code,w.coin_balance
      FROM user_profiles p JOIN wallets w ON w.user_id=p.user_id WHERE p.user_id=$1`,[user.id]);
    res.json({id:user.id,email:user.email,role:user.role_key,vip_level:user.vip_level,permissions:grants,...(extra.rows[0]||{})});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load profile'}); }
  finally { client.release(); }
});

// Public room discovery and creation. Voice transport is provisioned separately.
app.get('/api/rooms', auth, requireAppUser, async (_req,res) => {
  try {
    const result = await pool.query(`SELECT r.id,r.title,r.description,r.visibility,r.entry_fee_coins,r.max_participants,r.room_theme,r.status,
      p.display_name AS host_name,COUNT(m.user_id)::int AS participant_count
      FROM rooms r JOIN user_profiles p ON p.user_id=r.owner_user_id
      LEFT JOIN room_members m ON m.room_id=r.id AND m.left_at IS NULL
      WHERE r.status='live' AND r.visibility='public'
      GROUP BY r.id,p.display_name ORDER BY participant_count DESC,r.created_at DESC LIMIT 50`);
    res.json({rooms:result.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load rooms'}); }
});

app.post('/api/rooms', auth, requireAppUser, async (req,res) => {
  const title=String(req.body.title||'').trim();
  const description=String(req.body.description||'').trim().slice(0,500);
  const visibility=req.body.visibility==='private'?'private':'public';
  const max=Number(req.body.maxParticipants||12);
  const roomTheme=['Royal','Music','Gaming','Friends','Party','VIP'].includes(req.body.roomTheme)?req.body.roomTheme:'Royal';
  const fee=Number(req.body.entryFeeCoins||0);
  if (title.length<3 || title.length>60 || !Number.isInteger(max) || max<2 || max>12 || !Number.isSafeInteger(fee) || fee<0 || fee>1000000) return res.status(400).json({error:'Invalid room settings'});
  try {
    const created=await pool.query(`INSERT INTO rooms(owner_user_id,title,description,visibility,entry_fee_coins,max_participants,room_theme)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,title,description,visibility,entry_fee_coins,max_participants,room_theme,status,created_at`,
      [req.appUser.id,title,description,visibility,fee,max,roomTheme]);
    await pool.query(`INSERT INTO room_members(room_id,user_id,room_role,seat_no) VALUES($1,$2,'host',1)`,[created.rows[0].id,req.appUser.id]);
    res.status(201).json({room:created.rows[0]});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to create room'}); }
});

app.post('/api/rooms/:id/join', auth, requireAppUser, async (req,res) => {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const room=(await client.query(`SELECT * FROM rooms WHERE id=$1 AND status='live' FOR UPDATE`,[req.params.id])).rows[0];
    if (!room) { await client.query('ROLLBACK'); return res.status(404).json({error:'Room not found'}); }
    if (room.visibility==='private' && room.owner_user_id!==req.appUser.id) { await client.query('ROLLBACK'); return res.status(403).json({error:'Private room invitation required'}); }
    const count=await client.query('SELECT COUNT(*)::int AS n FROM room_members WHERE room_id=$1 AND left_at IS NULL',[room.id]);
    if (count.rows[0].n>=room.max_participants) { await client.query('ROLLBACK'); return res.status(409).json({error:'Room is full'}); }
    const existing=await client.query('SELECT 1 FROM room_members WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL',[room.id,req.appUser.id]);
    if (!existing.rowCount) await client.query(`INSERT INTO room_members(room_id,user_id,room_role) VALUES($1,$2,'participant')`,[room.id,req.appUser.id]);
    await client.query('COMMIT');
    res.json({status:'joined',roomId:room.id});
  } catch(e) { await client.query('ROLLBACK'); console.error(e); res.status(500).json({error:'Unable to join room'}); }
  finally { client.release(); }
});


// Leave a room cleanly and release the member's voice seat.
app.post('/api/rooms/:id/leave', auth, requireAppUser, async (req,res) => {
  try {
    const result=await pool.query(
      "UPDATE room_members SET left_at=NOW(),seat_no=NULL,mic_muted=true WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL RETURNING room_id",
      [req.params.id,req.appUser.id]
    );
    if (!result.rowCount) return res.json({status:'already_left'});
    res.json({status:'left'});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to leave room'}); }
});

// Twelve numbered voice seats. A member may occupy one seat at a time.
app.get('/api/rooms/:id/seats', auth, requireAppUser, async (req,res) => {
  try {
    const room=(await pool.query("SELECT id,max_participants FROM rooms WHERE id=$1 AND status='live'",[req.params.id])).rows[0];
    if (!room) return res.status(404).json({error:'Room not found'});
    const result=await pool.query(`SELECT m.seat_no,m.user_id,p.display_name,p.avatar_url,m.mic_muted,m.room_role
      FROM room_members m JOIN user_profiles p ON p.user_id=m.user_id
      WHERE m.room_id=$1 AND m.left_at IS NULL AND m.seat_no IS NOT NULL ORDER BY m.seat_no`,[room.id]);
    const occupied=new Map(result.rows.map(x=>[Number(x.seat_no),x]));
    const seats=Array.from({length:12},(_,i)=>({seatNo:i+1,occupied:occupied.has(i+1),...(occupied.get(i+1)||{})}));
    const mine=result.rows.find(x=>x.user_id===req.appUser.id);
    res.set('Cache-Control','no-store').json({seats,ownSeat:mine?Number(mine.seat_no):null,maxSeats:Number(room.max_participants||12)});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load room seats'}); }
});

app.post('/api/rooms/:id/seats/:seat/take', auth, requireAppUser, async (req,res) => {
  const seat=Number(req.params.seat);
  if (!Number.isInteger(seat)||seat<1||seat>12) return res.status(400).json({error:'Seat must be between 1 and 12'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const room=(await client.query("SELECT id,max_participants FROM rooms WHERE id=$1 AND status='live' FOR UPDATE",[req.params.id])).rows[0];
    if (!room) { await client.query('ROLLBACK'); return res.status(404).json({error:'Room not found'}); }
    if (seat>Number(room.max_participants)) { await client.query('ROLLBACK'); return res.status(400).json({error:'This room has only '+room.max_participants+' seats'}); }
    const member=(await client.query("SELECT 1 FROM room_members WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL FOR UPDATE",[room.id,req.appUser.id])).rowCount;
    if (!member) { await client.query('ROLLBACK'); return res.status(403).json({error:'Join the room before taking a seat'}); }
    const occupied=(await client.query("SELECT user_id FROM room_members WHERE room_id=$1 AND seat_no=$2 AND left_at IS NULL",[room.id,seat])).rows[0];
    if (occupied && occupied.user_id!==req.appUser.id) { await client.query('ROLLBACK'); return res.status(409).json({error:'This seat is already occupied'}); }
    await client.query("UPDATE room_members SET seat_no=$1 WHERE room_id=$2 AND user_id=$3 AND left_at IS NULL",[seat,room.id,req.appUser.id]);
    await client.query('COMMIT');
    res.json({status:'seated',seatNo:seat});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); if(e.code==='23505') return res.status(409).json({error:'This seat is already occupied'}); console.error(e); res.status(500).json({error:'Unable to take seat'}); }
  finally { client.release(); }
});

app.delete('/api/rooms/:id/seats/:seat', auth, requireAppUser, async (req,res) => {
  const seat=Number(req.params.seat);
  if (!Number.isInteger(seat)||seat<1||seat>12) return res.status(400).json({error:'Invalid seat'});
  try {
    const result=await pool.query("UPDATE room_members SET seat_no=NULL WHERE room_id=$1 AND user_id=$2 AND seat_no=$3 AND left_at IS NULL RETURNING seat_no",[req.params.id,req.appUser.id,seat]);
    if (!result.rowCount) return res.status(404).json({error:'You do not occupy this seat'});
    res.json({status:'seat_released'});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to release seat'}); }
});


// Issue a short-lived LiveKit token only to users who are active members of this app room.
app.post('/api/rooms/:id/voice-token', auth, requireAppUser, async (req,res) => {
  const roomId=String(req.params.id||'');
  if (!/^[0-9a-f-]{36}$/i.test(roomId)) return res.status(400).json({error:'Invalid room id'});
  const livekitUrl=process.env.LIVEKIT_URL;
  const apiKey=process.env.LIVEKIT_API_KEY;
  const apiSecret=process.env.LIVEKIT_API_SECRET;
  if (!livekitUrl || !apiKey || !apiSecret) return res.status(503).json({error:'Live voice service is not configured yet'});
  try {
    const membership=await pool.query(
      `SELECT r.id FROM rooms r JOIN room_members m ON m.room_id=r.id
       WHERE r.id=$1 AND r.status='live' AND m.user_id=$2 AND m.left_at IS NULL LIMIT 1`,
      [roomId,req.appUser.id]
    );
    if (!membership.rowCount) return res.status(403).json({error:'Join this room before connecting to voice'});
    const livekitRoom='voiceking-'+roomId;
    const participantIdentity='member-'+String(req.appUser.id).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48);
    const access=new AccessToken(apiKey,apiSecret,{identity:participantIdentity,ttl:'15m'});
    access.addGrant({roomJoin:true,room:livekitRoom,canPublish:true,canSubscribe:true,canPublishData:false});
    const token=await access.toJwt();
    res.set('Cache-Control','no-store').json({serverUrl:livekitUrl,token,roomName:livekitRoom,participantIdentity});
  } catch(e) {
    console.error('LiveKit token creation failed:',e?.message||'unknown error');
    res.status(500).json({error:'Unable to prepare live voice connection'});
  }
});

// Gift catalogue and atomic wallet-backed gifting.
app.get('/api/gifts', auth, requireAppUser, async (_req,res) => {
  try {
    const result=await pool.query('SELECT id,gift_key,name,image_url,coin_price FROM gifts WHERE is_active=true ORDER BY sort_order,name');
    res.set('Cache-Control','no-store').json({gifts:result.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load gifts'}); }
});

app.post('/api/gifts/send', auth, requireAppUser, async (req,res) => {
  const giftId=String(req.body?.giftId||'');
  const receiverId=String(req.body?.receiverUserId||'');
  const roomId=req.body?.roomId?String(req.body.roomId):null;
  const quantity=Number(req.body?.quantity||1);
  if (!/^[0-9a-f-]{36}$/i.test(giftId) || !/^[0-9a-f-]{36}$/i.test(receiverId) || (roomId && !/^[0-9a-f-]{36}$/i.test(roomId)) || !Number.isSafeInteger(quantity) || quantity<1 || quantity>99) return res.status(400).json({error:'Invalid gift details'});
  if (receiverId===req.appUser.id) return res.status(400).json({error:'You cannot send a gift to yourself'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const gift=(await client.query('SELECT id,name,coin_price FROM gifts WHERE id=$1 AND is_active=true FOR SHARE',[giftId])).rows[0];
    if (!gift) { await client.query('ROLLBACK'); return res.status(404).json({error:'Gift not available'}); }
    const receiver=(await client.query("SELECT id FROM app_users WHERE id=$1 AND status='active' FOR SHARE",[receiverId])).rows[0];
    if (!receiver) { await client.query('ROLLBACK'); return res.status(404).json({error:'Receiver not found'}); }
    if (roomId) {
      const members=await client.query('SELECT user_id FROM room_members WHERE room_id=$1 AND user_id=ANY($2::uuid[]) AND left_at IS NULL',[roomId,[req.appUser.id,receiverId]]);
      if (members.rowCount!==2) { await client.query('ROLLBACK'); return res.status(403).json({error:'Both users must be active room members'}); }
    }
    const total=Number(gift.coin_price)*quantity;
    if (!Number.isSafeInteger(total) || total<=0) { await client.query('ROLLBACK'); return res.status(400).json({error:'Invalid gift total'}); }
    const debit=await client.query('UPDATE wallets SET coin_balance=coin_balance-$1,updated_at=now() WHERE user_id=$2 AND coin_balance >= $1 RETURNING coin_balance',[total,req.appUser.id]);
    if (!debit.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({error:'Insufficient coins'}); }
    await client.query('INSERT INTO wallets(user_id,coin_balance) VALUES($1,0) ON CONFLICT(user_id) DO NOTHING',[receiverId]);
    const event=await client.query('INSERT INTO gift_events(sender_user_id,receiver_user_id,room_id,gift_id,quantity,total_coins) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at',[req.appUser.id,receiverId,roomId,giftId,quantity,total]);
    await client.query("INSERT INTO coin_transactions(user_id,amount,transaction_type,reference_id,idempotency_key,metadata) VALUES($1,$2,'gift_sent',$3,$4,$5::jsonb)",[req.appUser.id,-total,event.rows[0].id,'gift-sent:'+event.rows[0].id,JSON.stringify({gift_id:giftId,receiver_user_id:receiverId,quantity})]);
    await client.query("INSERT INTO coin_transactions(user_id,amount,transaction_type,reference_id,idempotency_key,metadata) VALUES($1,$2,'gift_received',$3,$4,$5::jsonb)",[receiverId,total,event.rows[0].id,'gift-received:'+event.rows[0].id,JSON.stringify({gift_id:giftId,sender_user_id:req.appUser.id,quantity})]);
    await client.query('COMMIT');
    res.status(201).json({status:'sent',gift:gift.name,quantity,totalCoins:total,remainingCoins:Number(debit.rows[0].coin_balance)});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to send gift'}); }
  finally { client.release(); }
});

app.get('/api/membership/plans', auth, requireAppUser, async (req,res) => {
  try {
    const [plans,current]=await Promise.all([
      pool.query('SELECT id,plan_key,name,coin_price,duration_days,benefits FROM membership_plans WHERE is_active=true ORDER BY coin_price,duration_days'),
      pool.query("SELECT p.plan_key,p.name,m.starts_at,m.ends_at FROM user_memberships m JOIN membership_plans p ON p.id=m.plan_id WHERE m.user_id=$1 AND m.status='active' AND m.ends_at>now() ORDER BY m.ends_at DESC LIMIT 1",[req.appUser.id])
    ]);
    res.set('Cache-Control','no-store').json({plans:plans.rows,current:current.rows[0]||null});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load VIP plans'}); }
});

// VIP plans are purchased with wallet coins. Main Owner and Co-Owners are exempt.
app.post('/api/membership/purchase', auth, requireAppUser, async (req,res) => {
  const planId=String(req.body?.planId||'');
  if (!/^[0-9a-f-]{36}$/i.test(planId)) return res.status(400).json({error:'Valid VIP plan required'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const plan=(await client.query('SELECT id,plan_key,name,coin_price,duration_days FROM membership_plans WHERE id=$1 AND is_active=true FOR SHARE',[planId])).rows[0];
    if (!plan) { await client.query('ROLLBACK'); return res.status(404).json({error:'VIP plan is not available'}); }
    const role=req.appUser.role_key;
    const exempt=role==='main_owner'||role==='co_owner';
    const price=Number(plan.coin_price);
    if (!exempt && (!Number.isSafeInteger(price)||price<1)) { await client.query('ROLLBACK'); return res.status(409).json({error:'VIP price has not been configured by Main Owner'}); }
    const current=(await client.query("SELECT id,ends_at FROM user_memberships WHERE user_id=$1 AND status='active' AND ends_at>now() ORDER BY ends_at DESC LIMIT 1 FOR UPDATE",[req.appUser.id])).rows[0];
    if (current) { await client.query('ROLLBACK'); return res.status(409).json({error:'You already have an active VIP membership',endsAt:current.ends_at}); }
    if (!exempt) {
      const debit=await client.query('UPDATE wallets SET coin_balance=coin_balance-$1,updated_at=now() WHERE user_id=$2 AND coin_balance >= $1 RETURNING coin_balance',[price,req.appUser.id]);
      if (!debit.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({error:'Insufficient coins'}); }
    }
    const membership=await client.query("INSERT INTO user_memberships(user_id,plan_id,starts_at,ends_at,status,payment_reference) VALUES($1,$2,now(),now()+($3::int * interval '1 day'),'active',$4) RETURNING id,starts_at,ends_at",[req.appUser.id,plan.id,plan.duration_days,'vip:'+randomUUID()]);
    if (!exempt) await client.query("INSERT INTO coin_transactions(user_id,amount,transaction_type,reference_id,idempotency_key,metadata) VALUES($1,$2,'admin_adjustment',$3,$4,$5::jsonb)",[req.appUser.id,-price,membership.rows[0].id,'vip:'+membership.rows[0].id,JSON.stringify({plan_key:plan.plan_key,plan_name:plan.name})]);
    await client.query('COMMIT');
    res.status(201).json({status:'active',plan:plan.name,endsAt:membership.rows[0].ends_at,coinsCharged:exempt?0:price,exempt});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to activate VIP'}); }
  finally { client.release(); }
});

app.put('/api/owner/vip-plans/:level', auth, async (req,res) => {
  const level=Number(req.params.level), coinPrice=Number(req.body?.coinPrice), durationDays=Number(req.body?.durationDays);
  if (!Number.isInteger(level)||level<1||level>14||!Number.isSafeInteger(coinPrice)||coinPrice<1||coinPrice>100000000||!Number.isInteger(durationDays)||durationDays<1||durationDays>3650) return res.status(400).json({error:'VIP level, coin price and duration are invalid'});
  const client=await pool.connect();
  try {
    const actor=await loadUser(client,req.identity);
    if (!actor||actor.role_key!=='main_owner'||actor.status!=='active') return res.status(403).json({error:'Main Owner only'});
    const plan=await client.query(`INSERT INTO membership_plans(plan_key,name,price_minor_units,currency,duration_days,benefits,is_active,coin_price)
      VALUES($1,$2,0,'INR',$3,jsonb_build_object('vip_level',$4),true,$5)
      ON CONFLICT(plan_key) DO UPDATE SET name=EXCLUDED.name,duration_days=EXCLUDED.duration_days,coin_price=EXCLUDED.coin_price,is_active=true,benefits=EXCLUDED.benefits
      RETURNING id,plan_key,name,coin_price,duration_days`,[`vip_${level}`,`VIP ${level}`,durationDays,level,coinPrice]);
    res.json({plan:plan.rows[0]});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to save VIP price'}); }
  finally { client.release(); }
});

app.get('/api/wallet', auth, requireAppUser, async (req,res) => {
  try { const r=await pool.query('SELECT coin_balance FROM wallets WHERE user_id=$1',[req.appUser.id]); res.json({coinBalance:r.rows[0]?.coin_balance||0}); }
  catch(e) { console.error(e); res.status(500).json({error:'Unable to load wallet'}); }
});

// Owner pricing controls: values remain JSON so the Owner can configure new products without schema changes.
app.get('/api/owner/settings', auth, async (req,res) => {
  const client=await pool.connect();
  try {
    const actor=await loadUser(client,req.identity);
    if (!actor || actor.role_key!=='main_owner' || actor.status!=='active') return res.status(403).json({error:'Main Owner only'});
    const [settings,gifts,plans]=await Promise.all([
      client.query('SELECT setting_key,value,updated_at FROM pricing_settings ORDER BY setting_key'),
      client.query('SELECT id,gift_key,name,image_url,coin_price,is_active,sort_order FROM gifts ORDER BY sort_order,name'),
      client.query('SELECT id,plan_key,name,price_minor_units,currency,duration_days,benefits,is_active FROM membership_plans ORDER BY price_minor_units')
    ]);
    res.json({settings:settings.rows,gifts:gifts.rows,membershipPlans:plans.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load owner settings'}); }
  finally { client.release(); }
});

app.put('/api/owner/settings/:key', auth, async (req,res) => {
  const key=String(req.params.key||'').trim();
  if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(key)) return res.status(400).json({error:'Invalid setting key'});
  const value=req.body?.value;
  if (value===undefined || JSON.stringify(value).length>4000) return res.status(400).json({error:'A JSON value up to 4KB is required'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const actor=await loadUser(client,req.identity);
    if (!actor || actor.role_key!=='main_owner' || actor.status!=='active') { await client.query('ROLLBACK'); return res.status(403).json({error:'Main Owner only'}); }
    await client.query(`INSERT INTO pricing_settings(setting_key,value,updated_by,updated_at) VALUES($1,$2::jsonb,$3,now())
      ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()`,[key,JSON.stringify(value),actor.id]);
    await client.query(`INSERT INTO admin_audit_logs(actor_user_id,action_key,target_type,target_id,details)
      VALUES($1,'pricing.setting.updated','pricing_setting',$2,$3::jsonb)`,[actor.id,key,JSON.stringify({value})]);
    await client.query('COMMIT'); res.json({status:'updated',key,value});
  } catch(e) { await client.query('ROLLBACK'); console.error(e); res.status(500).json({error:'Unable to update setting'}); }
  finally { client.release(); }
});

// Owner-only: assign an already registered app user to one of the two Co-Owner seats.
app.put('/api/owner/co-owners/:seat', auth, async (req,res) => {
  const seat = Number(req.params.seat);
  if (![1,2].includes(seat)) return res.status(400).json({error:'Seat must be 1 or 2'});
  const permissions = Array.isArray(req.body.permissions) ? [...new Set(req.body.permissions)] : [];
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || permissions.some(p=>typeof p!=='string')) return res.status(400).json({error:'Valid registered user email and permission keys required'});
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(9012028)');
    const actor = await loadUser(client, req.identity);
    if (!actor || actor.role_key !== 'main_owner' || actor.status !== 'active') { await client.query('ROLLBACK'); return res.status(403).json({error:'Main Owner only'}); }
    const target = await client.query("SELECT id FROM app_users WHERE lower(email)=$1 AND status='active' FOR UPDATE",[email]);
    if (!target.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'User must register and verify email first'}); }
    const targetId = target.rows[0].id;
    if (targetId === actor.id) { await client.query('ROLLBACK'); return res.status(400).json({error:'Main Owner cannot occupy a Co-Owner seat'}); }
    const ids = await client.query('SELECT id,permission_key FROM app_permissions WHERE permission_key=ANY($1::text[])',[permissions]);
    if (ids.rowCount !== permissions.length) { await client.query('ROLLBACK'); return res.status(400).json({error:'Unknown permission key'}); }
    const current = await client.query('SELECT seat_no,user_id FROM co_owner_seats WHERE seat_no IN (1,2) ORDER BY seat_no FOR UPDATE');
    const previousSeat = current.rows.find(x => x.user_id === targetId);
    if (previousSeat && Number(previousSeat.seat_no) !== seat) {
      await client.query('DELETE FROM co_owner_permission_grants WHERE seat_no=$1',[previousSeat.seat_no]);
      await client.query('UPDATE co_owner_seats SET user_id=NULL,granted_by=NULL,granted_at=NULL,revoked_at=now() WHERE seat_no=$1',[previousSeat.seat_no]);
    }
    const oldUser = current.rows.find(x => Number(x.seat_no) === seat)?.user_id;
    if (oldUser && oldUser !== targetId) {
      await client.query('DELETE FROM user_roles WHERE user_id=$1 AND role_id=2',[oldUser]);
      await client.query("INSERT INTO admin_audit_logs(actor_user_id,action_key,target_type,target_id,details) VALUES ($1,'co_owner.seat.revoked','app_user',$2,$3::jsonb)",[actor.id,oldUser,JSON.stringify({seat})]);
    }
    await client.query('DELETE FROM co_owner_permission_grants WHERE seat_no=$1',[seat]);
    await client.query('UPDATE co_owner_seats SET user_id=$1,granted_by=$2,granted_at=now(),revoked_at=NULL WHERE seat_no=$3',[targetId,actor.id,seat]);
    await client.query('INSERT INTO user_roles(user_id,role_id,granted_by) VALUES ($1,2,$2) ON CONFLICT (user_id,role_id) DO UPDATE SET granted_by=EXCLUDED.granted_by',[targetId,actor.id]);
    for (const p of ids.rows) await client.query('INSERT INTO co_owner_permission_grants(seat_no,permission_id,granted_by) VALUES ($1,$2,$3)',[seat,p.id,actor.id]);
    await client.query("INSERT INTO admin_audit_logs(actor_user_id,action_key,target_type,target_id,details) VALUES ($1,'co_owner.permissions.updated','app_user',$2,$3::jsonb)",[actor.id,targetId,JSON.stringify({seat,permissions})]);
    await client.query('COMMIT'); res.json({status:'updated',seat,permissions});
  } catch(e) { await client.query('ROLLBACK'); console.error(e); res.status(500).json({error:'Permission update failed'}); }
  finally { client.release(); }
});

app.get('/api/owner/co-owners', auth, async (req,res) => {
  const client = await pool.connect();
  try {
    const actor = await loadUser(client, req.identity);
    if (!actor || actor.role_key !== 'main_owner' || actor.status !== 'active') return res.status(403).json({error:'Main Owner only'});
    const result = await client.query(`SELECT s.seat_no,u.email,COALESCE(array_agg(p.permission_key) FILTER (WHERE p.permission_key IS NOT NULL),'{}') AS permissions
      FROM co_owner_seats s LEFT JOIN app_users u ON u.id=s.user_id
      LEFT JOIN co_owner_permission_grants g ON g.seat_no=s.seat_no
      LEFT JOIN app_permissions p ON p.id=g.permission_id
      GROUP BY s.seat_no,u.email ORDER BY s.seat_no`);
    res.json({seats:result.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load Co-Owner seats'}); }
  finally { client.release(); }
});


/**
 * Server-side authorization for delegated Co-Owner permissions.
 * Main Owner has full access; Co-Owners must have an active seat and
 * an explicit grant for each protected capability.
 */
async function requirePermission(permission) {
  return async (req, res, next) => {
    try {
      if (!req.appUser || req.appUser.status !== 'active') {
        return res.status(403).json({ error: 'Active app account required' });
      }
      if (req.appUser.role_key === 'main_owner') return next();
      if (req.appUser.role_key !== 'co_owner') {
        return res.status(403).json({ error: 'Permission denied' });
      }
      const granted = await pool.query(`
        SELECT 1
        FROM co_owner_seats s
        JOIN co_owner_permission_grants g ON g.seat_no = s.seat_no
        JOIN app_permissions p ON p.id = g.permission_id
        WHERE s.user_id = $1 AND s.revoked_at IS NULL
          AND p.permission_key = $2
        LIMIT 1
      `, [req.appUser.id, permission]);
      if (!granted.rowCount) return res.status(403).json({ error: 'Missing permission', permission });
      return next();
    } catch (e) {
      console.error(e);
      return res.status(500).json({ error: 'Unable to verify permission' });
    }
  };
}

// Delegated administration endpoints. The permission check is performed
// on every request using the current database grants (revocations apply immediately).
app.get('/api/admin/users', auth, requireAppUser, await requirePermission('users.manage'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  try {
    const result = await pool.query(
      `SELECT id,email,status,created_at FROM app_users ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ users: result.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Unable to load users' });
  }
});

app.get('/api/admin/audit-logs', auth, requireAppUser, await requirePermission('audit.view'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  try {
    const result = await pool.query(
      `SELECT id,actor_user_id,action_key,target_type,target_id,details,created_at
       FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ logs: result.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Unable to load audit logs' });
  }
});


app.get('/api/payments/coin-packs', auth, requireAppUser, async (_req, res) => {
  try {
    const result = await pool.query("SELECT value FROM pricing_settings WHERE setting_key='coin_packs' LIMIT 1");
    const packs = Array.isArray(result.rows[0]?.value) ? result.rows[0].value : [];
    res.set('Cache-Control', 'no-store').json({ packs: packs.filter(p => Number.isSafeInteger(Number(p.coins)) && Number.isSafeInteger(Number(p.price_inr)) && Number(p.coins) > 0 && Number(p.price_inr) > 0) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to load coin packs' });
  }
});

app.post('/api/payments/razorpay/order', auth, requireAppUser, async (req, res) => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return res.status(503).json({ error: 'Razorpay keys are not configured on the server' });
  const coins = Number(req.body?.coins);
  if (!Number.isSafeInteger(coins) || coins <= 0) return res.status(400).json({ error: 'Select a valid coin pack' });
  try {
    const configured = await pool.query("SELECT value FROM pricing_settings WHERE setting_key='coin_packs' LIMIT 1");
    const packs = Array.isArray(configured.rows[0]?.value) ? configured.rows[0].value : [];
    const pack = packs.find(p => Number(p.coins) === coins);
    if (!pack || !Number.isSafeInteger(Number(pack.price_inr)) || Number(pack.price_inr) <= 0) {
      return res.status(400).json({ error: 'Coin pack is unavailable' });
    }
    const amount = Number(pack.price_inr) * 100;
    if (!Number.isSafeInteger(amount) || amount < 100) return res.status(400).json({ error: 'Invalid pack amount' });
    const localId = randomUUID();
    const receipt = 'vk_' + localId.replace(/-/g, '').slice(0, 20);
    const authHeader = 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, currency: 'INR', receipt, notes: { app: 'VOICE KING', user_id: req.appUser.id, local_order_id: localId } })
    });
    const providerOrder = await response.json().catch(() => ({}));
    if (!response.ok || !providerOrder.id) {
      console.error('Razorpay order creation failed:', JSON.stringify({ httpStatus: response.status, code: providerOrder.error?.code || null, description: providerOrder.error?.description || null, field: providerOrder.error?.field || null, reason: providerOrder.error?.reason || null }));
      return res.status(502).json({ error: 'Unable to create Razorpay order' });
    }
    await pool.query(
      "INSERT INTO payment_orders(id,user_id,provider,provider_order_id,amount_minor_units,currency,coins_to_credit,status) VALUES($1,$2,'razorpay',$3,$4,'INR',$5,'created')",
      [localId, req.appUser.id, providerOrder.id, amount, coins]
    );
    res.set('Cache-Control', 'no-store').status(201).json({
      keyId, orderId: providerOrder.id, amount, currency: 'INR',
      coins, name: 'VOICE KING', description: coins + ' coins'
    });
  } catch (error) {
    console.error('Razorpay order creation failed:', error?.message || 'unknown error');
    res.status(500).json({ error: 'Unable to start payment' });
  }
});

app.post('/api/payments/razorpay/verify', auth, requireAppUser, async (req, res) => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return res.status(503).json({ error: 'Razorpay keys are not configured on the server' });
  const orderId = String(req.body?.razorpay_order_id || '');
  const paymentId = String(req.body?.razorpay_payment_id || '');
  const signature = String(req.body?.razorpay_signature || '');
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return res.status(400).json({ error: 'Invalid payment response' });
  }
  try {
    const local = await pool.query(
      "SELECT id,amount_minor_units,status,provider_payment_id FROM payment_orders WHERE provider='razorpay' AND provider_order_id=$1 AND user_id=$2 LIMIT 1",
      [orderId, req.appUser.id]
    );
    if (!local.rowCount) return res.status(404).json({ error: 'Payment order not found' });
    const expected = createHmac('sha256', keySecret).update(orderId + '|' + paymentId).digest('hex');
    if (!validHexSignature(expected, signature)) return res.status(400).json({ error: 'Payment signature verification failed' });
    const authHeader = 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), { headers: { Authorization: authHeader } });
    const payment = await response.json().catch(() => ({}));
    if (!response.ok || payment.order_id !== orderId || Number(payment.amount) !== Number(local.rows[0].amount_minor_units) || payment.currency !== 'INR' || payment.status !== 'captured') {
      return res.status(409).json({ error: 'Payment is not captured or does not match this order' });
    }
    const result = await settleRazorpayPayment({ orderId, paymentId, amountMinor: payment.amount });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    console.error('Razorpay verification failed:', error?.message || 'unknown error');
    res.status(500).json({ error: 'Unable to verify payment' });
  }
});


app.get('/api/admin/payments', auth, requireAppUser, await requirePermission('pricing.manage'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  try {
    const result = await pool.query(
      "SELECT id,user_id,provider,provider_order_id,provider_payment_id,amount_minor_units,currency,coins_to_credit,status,verified_at,created_at FROM payment_orders ORDER BY created_at DESC LIMIT $1",
      [limit]
    );
    res.json({ payments: result.rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to load payment history' });
  }
});


// Owner-only moderation: ban any registered account by ID/email for a chosen duration.
app.get('/api/owner/moderation/users', auth, async (req,res) => {
  const client=await pool.connect();
  try {
    const actor=await loadUser(client,req.identity);
    if (!actor || actor.role_key!=='main_owner' || actor.status!=='active') return res.status(403).json({error:'Main Owner only'});
    const q=String(req.query.q||'').trim().slice(0,120);
    const users=await client.query(`SELECT u.id,u.email,u.status,u.created_at,
      (SELECT json_build_object('reason',b.reason,'ends_at',b.ends_at) FROM user_bans b WHERE b.user_id=u.id AND b.revoked_at IS NULL AND (b.ends_at IS NULL OR b.ends_at>now()) ORDER BY b.created_at DESC LIMIT 1) AS active_ban
      FROM app_users u WHERE ($1='' OR u.email ILIKE '%'||$1||'%' OR u.id::text=$1) ORDER BY u.created_at DESC LIMIT 30`,[q]);
    res.set('Cache-Control','no-store').json({users:users.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to search users'}); }
  finally { client.release(); }
});
app.post('/api/owner/moderation/ban', auth, async (req,res) => {
  const target=String(req.body?.user_id||'').trim();
  const reason=String(req.body?.reason||'').trim().slice(0,500);
  const days=req.body?.days===null?null:Number(req.body?.days);
  if (!target || !reason || (days!==null && (!Number.isInteger(days)||days<1||days>3650))) return res.status(400).json({error:'User ID, reason and valid ban duration required'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const actor=await loadUser(client,req.identity);
    if (!actor || actor.role_key!=='main_owner' || actor.status!=='active') { await client.query('ROLLBACK'); return res.status(403).json({error:'Main Owner only'}); }
    const found=await client.query('SELECT id FROM app_users WHERE id::text=$1 OR lower(email)=lower($1) FOR UPDATE',[target]);
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'User not found'}); }
    if (found.rows[0].id===actor.id) { await client.query('ROLLBACK'); return res.status(400).json({error:'You cannot ban your own Main Owner account'}); }
    await client.query('UPDATE user_bans SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[found.rows[0].id]);
    const created=await client.query(`INSERT INTO user_bans(user_id,banned_by,reason,ends_at) VALUES($1,$2,$3,CASE WHEN $4::int IS NULL THEN NULL ELSE now()+($4::text||' days')::interval END) RETURNING id,ends_at`,[found.rows[0].id,actor.id,reason,days]);
    await client.query(`INSERT INTO admin_audit_logs(actor_user_id,action_key,target_type,target_id,details) VALUES($1,'user.banned','app_user',$2,$3::jsonb)`,[actor.id,found.rows[0].id,JSON.stringify({reason,days})]);
    await client.query('COMMIT'); res.status(201).json({status:'banned',ban:created.rows[0]});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to ban user'}); }
  finally { client.release(); }
});
app.post('/api/owner/moderation/unban', auth, async (req,res) => {
  const target=String(req.body?.user_id||'').trim();
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const actor=await loadUser(client,req.identity);
    if (!actor || actor.role_key!=='main_owner' || actor.status!=='active') { await client.query('ROLLBACK'); return res.status(403).json({error:'Main Owner only'}); }
    const found=await client.query('SELECT id FROM app_users WHERE id::text=$1 OR lower(email)=lower($1)',[target]);
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'User not found'}); }
    await client.query('UPDATE user_bans SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[found.rows[0].id]);
    await client.query(`INSERT INTO admin_audit_logs(actor_user_id,action_key,target_type,target_id,details) VALUES($1,'user.unbanned','app_user',$2,'{}'::jsonb)`,[actor.id,found.rows[0].id]);
    await client.query('COMMIT'); res.json({status:'unbanned'});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to unban user'}); }
  finally { client.release(); }
});


const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const publicUserSelect = `SELECT u.id,p.display_name,p.avatar_url,p.bio
  FROM app_users u LEFT JOIN user_profiles p ON p.user_id=u.id
  WHERE u.id=$1 AND u.status='active'`;

// Social discovery: only active accounts, never expose email addresses.
app.get('/api/social/users', auth, requireAppUser, async (req,res) => {
  const q=String(req.query.q||'').trim().slice(0,60);
  if (q.length<2) return res.json({users:[]});
  try {
    const r=await pool.query(`SELECT u.id,COALESCE(NULLIF(p.display_name,''),'VOICE KING MEMBER') AS display_name,p.avatar_url
      FROM app_users u LEFT JOIN user_profiles p ON p.user_id=u.id
      WHERE u.status='active' AND u.id<>$1
        AND (COALESCE(p.display_name,'') ILIKE '%'||$2||'%' OR u.email ILIKE '%'||$2||'%')
      ORDER BY p.display_name NULLS LAST LIMIT 25`,[req.appUser.id,q]);
    res.set('Cache-Control','no-store').json({users:r.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to search members'}); }
});

app.get('/api/friends', auth, requireAppUser, async (req,res) => {
  try {
    const r=await pool.query(`SELECT u.id,COALESCE(NULLIF(p.display_name,''),'VOICE KING MEMBER') AS display_name,p.avatar_url,f.created_at
      FROM friendships f JOIN app_users u ON u.id=CASE WHEN f.user_low=$1 THEN f.user_high ELSE f.user_low END
      LEFT JOIN user_profiles p ON p.user_id=u.id
      WHERE (f.user_low=$1 OR f.user_high=$1) AND u.status='active'
      ORDER BY f.created_at DESC`,[req.appUser.id]);
    res.set('Cache-Control','no-store').json({friends:r.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load friends'}); }
});

app.get('/api/friends/requests', auth, requireAppUser, async (req,res) => {
  try {
    const r=await pool.query(`SELECT fr.id,fr.requester_id,fr.recipient_id,fr.created_at,
      COALESCE(NULLIF(p.display_name,''),'VOICE KING MEMBER') AS display_name,p.avatar_url,
      CASE WHEN fr.recipient_id=$1 THEN 'incoming' ELSE 'outgoing' END AS direction
      FROM friend_requests fr JOIN app_users u ON u.id=CASE WHEN fr.recipient_id=$1 THEN fr.requester_id ELSE fr.recipient_id END
      LEFT JOIN user_profiles p ON p.user_id=u.id
      WHERE (fr.recipient_id=$1 OR fr.requester_id=$1) AND fr.status='pending' AND u.status='active'
      ORDER BY fr.created_at DESC LIMIT 100`,[req.appUser.id]);
    res.set('Cache-Control','no-store').json({requests:r.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load friend requests'}); }
});

app.post('/api/friends/requests', auth, requireAppUser, async (req,res) => {
  const target=String(req.body?.user_id||'');
  if (!uuidPattern.test(target) || target===req.appUser.id) return res.status(400).json({error:'Valid other user_id required'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const exists=await client.query("SELECT id FROM app_users WHERE id=$1 AND status='active' FOR SHARE",[target]);
    if (!exists.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Member not found'}); }
    const low=[req.appUser.id,target].sort()[0], high=[req.appUser.id,target].sort()[1];
    const already=await client.query('SELECT 1 FROM friendships WHERE user_low=$1 AND user_high=$2',[low,high]);
    if (already.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({error:'Already friends'}); }
    const reverse=await client.query("SELECT id FROM friend_requests WHERE requester_id=$1 AND recipient_id=$2 AND status='pending' FOR UPDATE",[target,req.appUser.id]);
    if (reverse.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({error:'This member already sent you a request; accept it instead',request_id:reverse.rows[0].id}); }
    const created=await client.query(`INSERT INTO friend_requests(requester_id,recipient_id,status)
      VALUES($1,$2,'pending') ON CONFLICT(requester_id,recipient_id) DO UPDATE SET status='pending',created_at=now()
      RETURNING id,status,created_at`,[req.appUser.id,target]);
    await client.query('COMMIT'); res.status(201).json({request:created.rows[0]});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to send friend request'}); }
  finally { client.release(); }
});

app.post('/api/friends/requests/:id/respond', auth, requireAppUser, async (req,res) => {
  if (!uuidPattern.test(req.params.id)) return res.status(400).json({error:'Invalid request ID'});
  const action=req.body?.action;
  if (!['accept','reject'].includes(action)) return res.status(400).json({error:'Action must be accept or reject'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const r=await client.query("SELECT * FROM friend_requests WHERE id=$1 AND recipient_id=$2 AND status='pending' FOR UPDATE",[req.params.id,req.appUser.id]);
    if (!r.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Pending request not found'}); }
    const fr=r.rows[0];
    if (action==='accept') {
      const low=[fr.requester_id,fr.recipient_id].sort()[0], high=[fr.requester_id,fr.recipient_id].sort()[1];
      await client.query('INSERT INTO friendships(user_low,user_high) VALUES($1,$2) ON CONFLICT DO NOTHING',[low,high]);
    }
    await client.query("UPDATE friend_requests SET status=$1,responded_at=now() WHERE id=$2",[action==='accept'?'accepted':'rejected',fr.id]);
    await client.query('COMMIT'); res.json({status:action==='accept'?'friends':'rejected'});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error(e); res.status(500).json({error:'Unable to respond to request'}); }
  finally { client.release(); }
});

app.delete('/api/friends/:userId', auth, requireAppUser, async (req,res) => {
  const target=req.params.userId;
  if (!uuidPattern.test(target) || target===req.appUser.id) return res.status(400).json({error:'Valid friend user ID required'});
  const ids=[req.appUser.id,target].sort();
  try {
    const r=await pool.query('DELETE FROM friendships WHERE user_low=$1 AND user_high=$2 RETURNING user_low',[ids[0],ids[1]]);
    if (!r.rowCount) return res.status(404).json({error:'Friendship not found'});
    res.json({status:'removed'});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to remove friend'}); }
});

app.get('/api/messages/:userId', auth, requireAppUser, async (req,res) => {
  const other=req.params.userId;
  if (!uuidPattern.test(other) || other===req.appUser.id) return res.status(400).json({error:'Valid conversation user ID required'});
  const before=req.query.before?new Date(String(req.query.before)):null;
  if (before && Number.isNaN(before.getTime())) return res.status(400).json({error:'Invalid before timestamp'});
  try {
    const friend=await pool.query('SELECT 1 FROM friendships WHERE user_low=$1 AND user_high=$2',[...[req.appUser.id,other].sort()]);
    if (!friend.rowCount) return res.status(403).json({error:'You can message friends only'});
    const r=await pool.query(`SELECT id,sender_id,recipient_id,body,created_at,read_at FROM direct_messages
      WHERE ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))
        AND ($3::timestamptz IS NULL OR created_at<$3)
      ORDER BY created_at DESC LIMIT 50`,[req.appUser.id,other,before]);
    await pool.query('UPDATE direct_messages SET read_at=now() WHERE sender_id=$1 AND recipient_id=$2 AND read_at IS NULL',[other,req.appUser.id]);
    res.set('Cache-Control','no-store').json({messages:r.rows.reverse()});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load conversation'}); }
});

app.post('/api/messages/:userId', auth, requireAppUser, async (req,res) => {
  const other=req.params.userId, body=String(req.body?.body||'').trim();
  if (!uuidPattern.test(other) || other===req.appUser.id) return res.status(400).json({error:'Valid recipient user ID required'});
  if (!body || body.length>2000) return res.status(400).json({error:'Message must contain 1 to 2000 characters'});
  try {
    const friend=await pool.query('SELECT 1 FROM friendships WHERE user_low=$1 AND user_high=$2',[...[req.appUser.id,other].sort()]);
    if (!friend.rowCount) return res.status(403).json({error:'You can message friends only'});
    const target=await pool.query("SELECT 1 FROM app_users WHERE id=$1 AND status='active'",[other]);
    if (!target.rowCount) return res.status(404).json({error:'Recipient not found'});
    const r=await pool.query('INSERT INTO direct_messages(sender_id,recipient_id,body) VALUES($1,$2,$3) RETURNING id,sender_id,recipient_id,body,created_at,read_at',[req.appUser.id,other,body]);
    res.status(201).json({message:r.rows[0]});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to send message'}); }
});

app.get('/api/messages', auth, requireAppUser, async (req,res) => {
  try {
    const r=await pool.query(`SELECT DISTINCT ON (peer.id) peer.id,
      COALESCE(NULLIF(p.display_name,''),'VOICE KING MEMBER') AS display_name,p.avatar_url,
      m.body AS last_message,m.created_at,
      (SELECT COUNT(*)::int FROM direct_messages unread WHERE unread.sender_id=peer.id AND unread.recipient_id=$1 AND unread.read_at IS NULL) AS unread_count
      FROM direct_messages m
      JOIN app_users peer ON peer.id=CASE WHEN m.sender_id=$1 THEN m.recipient_id ELSE m.sender_id END
      LEFT JOIN user_profiles p ON p.user_id=peer.id
      WHERE (m.sender_id=$1 OR m.recipient_id=$1) AND peer.status='active'
      ORDER BY peer.id,m.created_at DESC`,[req.appUser.id]);
    res.set('Cache-Control','no-store').json({conversations:r.rows});
  } catch(e) { console.error(e); res.status(500).json({error:'Unable to load conversations'}); }
});


const weekStartUtc = (date = new Date()) => {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

// Server-authoritative Royal Quiz. Correct answers award leaderboard points; clients never submit point values.
const royalQuizQuestions = [
  {q:'Which planet is known as the Red Planet?',choices:['Venus','Mars','Jupiter','Mercury'],answer:1},
  {q:'How many sides does a hexagon have?',choices:['Five','Six','Seven','Eight'],answer:1},
  {q:'Which is the largest ocean on Earth?',choices:['Atlantic','Indian','Pacific','Arctic'],answer:2},
  {q:'What is 12 × 8?',choices:['86','92','96','108'],answer:2},
  {q:'Which gas do plants absorb from the air?',choices:['Oxygen','Carbon dioxide','Nitrogen','Hydrogen'],answer:1},
  {q:'How many minutes are in two hours?',choices:['100','110','120','140'],answer:2},
  {q:'Which animal is the largest mammal?',choices:['Elephant','Blue whale','Giraffe','Hippopotamus'],answer:1},
  {q:'What is the capital of Japan?',choices:['Seoul','Beijing','Tokyo','Bangkok'],answer:2},
  {q:'Which shape has three sides?',choices:['Square','Triangle','Pentagon','Circle'],answer:1},
  {q:'What is the boiling point of water at sea level in Celsius?',choices:['50','80','100','120'],answer:2}
];
app.post('/api/games/royal-quiz/start', auth, requireAppUser, async (req,res) => {
  try {
    const q=royalQuizQuestions[Math.floor(Math.random()*royalQuizQuestions.length)];
    const created=await pool.query(`INSERT INTO royal_quiz_sessions(user_id,question,choices,correct_index,expires_at)
      VALUES($1,$2,$3::jsonb,$4,now()+interval '2 minutes') RETURNING id,expires_at`,
      [req.appUser.id,q.q,JSON.stringify(q.choices),q.answer]);
    res.set('Cache-Control','no-store').json({sessionId:created.rows[0].id,question:q.q,choices:q.choices,expiresAt:created.rows[0].expires_at});
  } catch(e) { console.error('Royal Quiz start failed:',e.message); res.status(500).json({error:'Unable to start quiz'}); }
});
app.post('/api/games/royal-quiz/answer', auth, requireAppUser, async (req,res) => {
  const sessionId=String(req.body?.sessionId||''), choice=Number(req.body?.choice);
  if(!uuidPattern.test(sessionId)||!Number.isInteger(choice)||choice<0||choice>3) return res.status(400).json({error:'Invalid quiz answer'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const q=await client.query('SELECT * FROM royal_quiz_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE',[sessionId,req.appUser.id]);
    if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Quiz session not found'});}
    const session=q.rows[0];
    if(session.answered_at){await client.query('ROLLBACK');return res.status(409).json({error:'This quiz was already answered'});}
    if(new Date(session.expires_at).getTime()<Date.now()){await client.query('UPDATE royal_quiz_sessions SET answered_at=now() WHERE id=$1',[sessionId]);await client.query('COMMIT');return res.status(410).json({error:'Quiz expired. Start another round.'});}
    const correct=choice===Number(session.correct_index);
    const earnedToday=correct?await client.query(`SELECT COALESCE(SUM(points),0)::int AS points FROM leaderboard_score_events
      WHERE user_id=$1 AND game='royal_quiz' AND occurred_at>=date_trunc('day',now())`,[req.appUser.id]):{rows:[{points:0}]};
    const points=correct&&Number(earnedToday.rows[0].points)<50?10:0;
    await client.query('UPDATE royal_quiz_sessions SET answered_at=now(),selected_index=$2,awarded_points=$3 WHERE id=$1',[sessionId,choice,points]);
    if(points){
      const week=weekStartUtc();
      await client.query(`INSERT INTO leaderboard_score_events(event_id,user_id,game,points,occurred_at,week_start)
        VALUES($1,$2,'royal_quiz',$3,now(),$4::date)`,[sessionId,req.appUser.id,points,week]);
      await client.query(`INSERT INTO leaderboard_weekly_points(user_id,week_start,points)
        VALUES($1,$2::date,$3) ON CONFLICT(user_id,week_start) DO UPDATE
        SET points=leaderboard_weekly_points.points+EXCLUDED.points,updated_at=now()`,[req.appUser.id,week,points]);
    }
    await client.query('COMMIT');
    res.json({correct,points,correctAnswer:Number(session.correct_index),message:!correct?'Not quite. No points this round.':points?'Correct! 10 points added to your weekly ranking.':'Correct, but your daily Royal Quiz points limit (50) has been reached.'});
  } catch(e){await client.query('ROLLBACK').catch(()=>{});console.error('Royal Quiz answer failed:',e.message);res.status(500).json({error:'Unable to submit answer'});}
  finally{client.release();}
});

// Weekly Royal Champions: points come only from trusted game services signing events.
app.get('/api/leaderboard/weekly', auth, requireAppUser, async (_req,res) => {
  try {
    const week = weekStartUtc();
    const result = await pool.query(`SELECT p.user_id AS "userId",
      COALESCE(NULLIF(up.display_name,''),'VOICE KING MEMBER') AS "displayName",
      up.avatar_url AS "avatarUrl",p.points,
      ROW_NUMBER() OVER (ORDER BY p.points DESC,p.updated_at ASC,p.user_id ASC)::int AS rank,
      CASE WHEN ROW_NUMBER() OVER (ORDER BY p.points DESC,p.updated_at ASC,p.user_id ASC)=1 THEN 'Royal Champion'
           WHEN ROW_NUMBER() OVER (ORDER BY p.points DESC,p.updated_at ASC,p.user_id ASC)<=3 THEN 'Royal Elite'
           ELSE 'Royal Star' END AS title
      FROM leaderboard_weekly_points p JOIN user_profiles up ON up.user_id=p.user_id
      WHERE p.week_start=$1::date AND p.points>0
      ORDER BY p.points DESC,p.updated_at ASC,p.user_id ASC LIMIT 100`,[week]);
    const config = await pool.query("SELECT value FROM pricing_settings WHERE setting_key='royal_champions_rewards' LIMIT 1");
    res.set('Cache-Control','no-store').json({weekStart:week,entries:result.rows,rewards:Array.isArray(config.rows[0]?.value)?config.rows[0].value:[]});
  } catch(e) { console.error('Leaderboard read failed:',e.message); res.status(500).json({error:'Unable to load weekly leaderboard'}); }
});

// This endpoint is for trusted game servers only. Never expose the signing secret in the mobile app.
app.post('/api/internal/leaderboard/score', async (req,res) => {
  const secret=process.env.LEADERBOARD_EVENT_SECRET;
  if (!secret) return res.status(503).json({error:'Leaderboard scoring is not configured'});
  const userId=String(req.body?.userId||''),eventId=String(req.body?.eventId||''),game=String(req.body?.game||'');
  const points=Number(req.body?.points),occurredAt=String(req.body?.occurredAt||'');
  const payload=[userId,eventId,game,String(points),occurredAt].join(':');
  const received=String(req.headers['x-vk-event-signature']||'');
  const expected=createHmac('sha256',secret).update(payload).digest('hex');
  if (!validHexSignature(expected,received)) return res.status(401).json({error:'Invalid game event signature'});
  if (!uuidPattern.test(userId)||!uuidPattern.test(eventId)||! /^[a-z0-9_-]{2,40}$/i.test(game)||!Number.isSafeInteger(points)||points<1||points>10000||!Number.isFinite(Date.parse(occurredAt))||Math.abs(Date.now()-Date.parse(occurredAt))>5*60*1000)
    return res.status(400).json({error:'Invalid score event'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const active=await client.query("SELECT 1 FROM app_users WHERE id=$1 AND status='active' FOR SHARE",[userId]);
    if (!active.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Active player not found'}); }
    const week=weekStartUtc(new Date(occurredAt));
    const inserted=await client.query(`INSERT INTO leaderboard_score_events(event_id,user_id,game,points,occurred_at,week_start)
      VALUES($1,$2,$3,$4,$5,$6::date) ON CONFLICT(event_id) DO NOTHING RETURNING event_id`,[eventId,userId,game,points,occurredAt,week]);
    if (!inserted.rowCount) { await client.query('COMMIT'); return res.json({status:'duplicate_event'}); }
    await client.query(`INSERT INTO leaderboard_weekly_points(user_id,week_start,points)
      VALUES($1,$2::date,$3) ON CONFLICT(user_id,week_start) DO UPDATE
      SET points=leaderboard_weekly_points.points+EXCLUDED.points,updated_at=now()`,[userId,week,points]);
    await client.query('COMMIT');
    res.status(201).json({status:'recorded',weekStart:week});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error('Leaderboard score write failed:',e.message); res.status(500).json({error:'Unable to record score'}); }
  finally { client.release(); }
});

app.post('/api/owner/leaderboard/settle', auth, async (req,res) => {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const actor=await loadUser(client,req.identity);
    if (!actor||actor.role_key!=='main_owner'||actor.status!=='active') { await client.query('ROLLBACK'); return res.status(403).json({error:'Main Owner only'}); }
    const week=String(req.body?.weekStart||weekStartUtc(new Date(Date.now()-7*86400000)));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) { await client.query('ROLLBACK'); return res.status(400).json({error:'Invalid weekStart'}); }
    const cfg=await client.query("SELECT value FROM pricing_settings WHERE setting_key='royal_champions_rewards' LIMIT 1");
    const rewards=Array.isArray(cfg.rows[0]?.value)?cfg.rows[0].value:[];
    if (rewards.length<5 || rewards.slice(0,5).some(r=>!Number.isSafeInteger(Number(r?.coins))||Number(r.coins)<0||Number(r.coins)>10000000)) {
      await client.query('ROLLBACK');
      return res.status(409).json({error:'Configure valid Coin rewards for all five ranks before settlement'});
    }
    const top=await client.query(`SELECT p.user_id,p.points FROM leaderboard_weekly_points p
      WHERE p.week_start=$1::date AND p.points>0 ORDER BY p.points DESC,p.updated_at ASC,p.user_id ASC LIMIT 5 FOR UPDATE`,[week]);
    const paid=[];
    for(let i=0;i<top.rows.length;i++){
      const coins=Number(rewards[i]?.coins||0);
      if(!Number.isSafeInteger(coins)||coins<0||coins>10000000) throw new Error('Invalid reward configuration for rank '+(i+1));
      const entry=top.rows[i];
      const payout=await client.query(`INSERT INTO leaderboard_payouts(week_start,user_id,rank,points,coins)
        VALUES($1::date,$2,$3,$4,$5) ON CONFLICT(week_start,rank) DO NOTHING RETURNING id`,[week,entry.user_id,i+1,entry.points,coins]);
      if(!payout.rowCount) continue;
      if(coins>0){
        await client.query('INSERT INTO wallets(user_id,coin_balance) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET coin_balance=wallets.coin_balance+EXCLUDED.coin_balance,updated_at=now()',[entry.user_id,coins]);
        await client.query("INSERT INTO coin_transactions(user_id,amount,transaction_type,reference_id,idempotency_key,metadata) VALUES($1,$2,'reward',$3,$4,$5::jsonb)",[entry.user_id,coins,payout.rows[0].id,'royal-champions:'+week+':'+(i+1),JSON.stringify({week_start:week,rank:i+1,points:entry.points})]);
      }
      paid.push({rank:i+1,userId:entry.user_id,points:entry.points,coins});
    }
    await client.query('COMMIT');
    res.json({status:'settled',weekStart:week,payouts:paid});
  } catch(e) { await client.query('ROLLBACK').catch(()=>{}); console.error('Leaderboard settlement failed:',e.message); res.status(500).json({error:'Unable to settle weekly rewards'}); }
  finally { client.release(); }
});


 // Authenticated multiplayer lobby foundation. Matches never stake or transfer coins.
 app.get('/api/multiplayer/games', auth, requireAppUser, async (_req,res) => {
   const ids=['luckyfruit','giftwheel','royalquiz','lucky77-pro','greedybaby','greedystar','lucky-crash','lucky777','crashrocket','super-gems','original-777','megajackpot','dragonvstiger','lucky-bag','video-music','pk','super-winner'];
   res.json({games:ids.map(id=>({id,name:id.toUpperCase().replaceAll('-',' '),mode:'multiplayer',minPlayers:2,maxPlayers:8}))});
 });
 app.post('/api/multiplayer/rooms', auth, requireAppUser, async (req,res) => {
   const game=String(req.body?.game||''); const title=String(req.body?.title||'').trim().slice(0,50); const max=Number(req.body?.maxPlayers||8);
   const ids=new Set(['luckyfruit','giftwheel','royalquiz','lucky77-pro','greedybaby','greedystar','lucky-crash','lucky777','crashrocket','super-gems','original-777','megajackpot','dragonvstiger','lucky-bag','video-music','pk','super-winner']);
   if(!ids.has(game)||!Number.isInteger(max)||max<2||max>12)return res.status(400).json({error:'Invalid game room settings'});
   const client=await pool.connect();
   try { await client.query('BEGIN');
     const room=(await client.query('INSERT INTO multiplayer_game_rooms(game_key,title,host_user_id,max_players) VALUES($1,$2,$3,$4) RETURNING id,game_key,title,status,max_players,created_at',[game,title||game.toUpperCase(),req.appUser.id,max])).rows[0];
     await client.query('INSERT INTO multiplayer_game_players(room_id,user_id) VALUES($1,$2)',[room.id,req.appUser.id]);
     await client.query('COMMIT');res.status(201).json({room});
   } catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'Unable to create game room'});} finally{client.release();}
 });
 app.get('/api/multiplayer/rooms', auth, requireAppUser, async(req,res)=>{
   const game=String(req.query.game||'');
   try{
     const q=await pool.query("SELECT r.id,r.game_key,r.title,r.status,r.max_players,r.created_at,count(p.user_id)::int AS player_count FROM multiplayer_game_rooms r LEFT JOIN multiplayer_game_players p ON p.room_id=r.id AND p.left_at IS NULL WHERE r.status='waiting' AND ($1='' OR r.game_key=$1) GROUP BY r.id ORDER BY r.created_at DESC LIMIT 40",[game]);
     res.set('Cache-Control','no-store').json({rooms:q.rows});
   }catch(e){console.error(e);res.status(500).json({error:'Unable to list game rooms'});}
 });
 app.post('/api/multiplayer/rooms/:id/join', auth, requireAppUser, async(req,res)=>{
   const client=await pool.connect(); try { await client.query('BEGIN');
     const room=(await client.query("SELECT * FROM multiplayer_game_rooms WHERE id=$1 AND status IN ('waiting','active') FOR UPDATE",[req.params.id])).rows[0];
     if(!room){await client.query('ROLLBACK');return res.status(404).json({error:'Game room not found'});}
     const count=await client.query('SELECT count(*)::int n FROM multiplayer_game_players WHERE room_id=$1 AND left_at IS NULL',[room.id]);
     const exists=await client.query('SELECT 1 FROM multiplayer_game_players WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL',[room.id,req.appUser.id]);
     if(!exists.rowCount&&count.rows[0].n>=room.max_players){await client.query('ROLLBACK');return res.status(409).json({error:'Game room is full'});}
     if(!exists.rowCount)await client.query('INSERT INTO multiplayer_game_players(room_id,user_id) VALUES($1,$2)',[room.id,req.appUser.id]);
     await client.query('COMMIT');res.json({status:'joined',roomId:room.id});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'Unable to join game room'});}finally{client.release();}
 });
 app.get('/api/multiplayer/rooms/:id/state', auth, requireAppUser, async(req,res)=>{
   try {
     const member=await pool.query('SELECT r.id,r.game_key,r.title,r.status,r.max_players,r.host_user_id FROM multiplayer_game_rooms r JOIN multiplayer_game_players p ON p.room_id=r.id WHERE r.id=$1 AND p.user_id=$2 AND p.left_at IS NULL',[req.params.id,req.appUser.id]);
     if(!member.rowCount)return res.status(403).json({error:'Join this game room first'});
     const room=member.rows[0];
     const players=await pool.query('SELECT p.user_id,p.ready,p.score,u.display_name FROM multiplayer_game_players p JOIN user_profiles u ON u.user_id=p.user_id WHERE p.room_id=$1 AND p.left_at IS NULL ORDER BY p.joined_at',[room.id]);
     const events=await pool.query('SELECT id,user_id,event_type,payload,created_at FROM multiplayer_game_events WHERE room_id=$1 ORDER BY id DESC LIMIT 50',[room.id]);
     res.set('Cache-Control','no-store').json({room:{id:room.id,game:room.game_key,title:room.title,status:room.status,maxPlayers:room.max_players,hostUserId:room.host_user_id},players:players.rows,events:events.rows.reverse()});
   }catch(e){console.error(e);res.status(500).json({error:'Unable to load game state'});}
 });
 app.post('/api/multiplayer/rooms/:id/ready', auth, requireAppUser, async(req,res)=>{
   const ready=req.body?.ready===true;
   const client=await pool.connect();
   try {
     await client.query('BEGIN');
     const u=await client.query('UPDATE multiplayer_game_players SET ready=$1 WHERE room_id=$2 AND user_id=$3 AND left_at IS NULL RETURNING room_id',[ready,req.params.id,req.appUser.id]);
     if(!u.rowCount){await client.query('ROLLBACK');return res.status(403).json({error:'You are not in this game room'});}
     await client.query("INSERT INTO multiplayer_game_events(room_id,user_id,event_type,payload) VALUES($1,$2,'ready',jsonb_build_object('ready',$3::boolean))",[req.params.id,req.appUser.id,ready]);
     const counts=await client.query("SELECT count(*)::int total,count(*) FILTER(WHERE ready)::int ready FROM multiplayer_game_players WHERE room_id=$1 AND left_at IS NULL",[req.params.id]);
     let started=false;
     if(counts.rows[0].total>=2&&counts.rows[0].total===counts.rows[0].ready){
       const start=await client.query("UPDATE multiplayer_game_rooms SET status='active',started_at=now() WHERE id=$1 AND status='waiting' RETURNING id",[req.params.id]);
       started=!!start.rowCount;
       if(started) await client.query("INSERT INTO multiplayer_game_events(room_id,user_id,event_type,payload) VALUES($1,$2,'game_started','{}'::jsonb)",[req.params.id,req.appUser.id]);
     }
     await client.query('COMMIT');res.json({status:'updated',ready,started});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'Unable to update ready status'});}
   finally{client.release();}
 });
 app.post('/api/multiplayer/rooms/:id/action', auth, requireAppUser, async(req,res)=>{
   const client=await pool.connect();
   try{
     await client.query('BEGIN');
     const room=(await client.query("SELECT id,game_key,status FROM multiplayer_game_rooms WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
     if(!room||room.status!=='active'){await client.query('ROLLBACK');return res.status(409).json({error:'Game is not active yet'});}
     const player=(await client.query("SELECT score FROM multiplayer_game_players WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL FOR UPDATE",[room.id,req.appUser.id])).rows[0];
     if(!player){await client.query('ROLLBACK');return res.status(403).json({error:'Join this room first'});}
     const move=String(req.body?.move||'');
     const pick=(n)=>Math.floor(Math.random()*n);
     let points=0,outcome='',eventType='round';
     const exact=(choices)=>choices.includes(move);
     const rules={
       luckyfruit:()=>{if(!exact(['cherry','grapes','lemon','watermelon','orange','apple']))throw Error('Choose a fruit');const landed=['cherry','grapes','lemon','watermelon','orange','apple'][pick(6)];points=move===landed?5:1;outcome='Server fruit: '+landed;},
       giftwheel:()=>{if(move!=='spin')throw Error('Spin the wheel');const prizes=[['GOLD',5],['CROWN',7],['STAR',3],['GIFT',4],['DIAMOND',8],['ROYAL',6]];const prize=prizes[pick(prizes.length)];points=prize[1];outcome='Wheel landed on '+prize[0];},
       royalquiz:()=>{if(!/^[0-3]$/.test(move))throw Error('Choose an answer');const answer=String(pick(4));points=move===answer?5:0;outcome=points?'Correct answer':'Incorrect answer';},
       'lucky77-pro':()=>{if(!/^[1-7]$/.test(move))throw Error('Pick 1 to 7');const n=String(1+pick(7));points=move===n?7:1;outcome='Lucky number: '+n;},
       greedybaby:()=>{if(!exact(['red','blue','gold','green']))throw Error('Choose a star colour');const colour=['red','blue','gold','green'][pick(4)];points=move===colour?4:1;outcome='Golden star: '+colour;},
       greedystar:()=>{if(!/^[1-3]$/.test(move))throw Error('Choose star 1, 2 or 3');points=Number(move)+pick(3);outcome='Star collected · '+points+' points';},
       'lucky-crash':()=>{if(!exact(['cashout','hold']))throw Error('Choose cashout or hold');const crash=1+pick(5);points=move==='cashout'?crash:0;outcome=move==='cashout'?'Safe cashout · x'+crash:'Rocket crashed · 0 points';},
       lucky777:()=>{if(!/^[1-7]$/.test(move))throw Error('Pick a lucky digit');const n=String(1+pick(7));points=move===n?6:0;outcome='Winning digit: '+n;},
       crashrocket:()=>{if(!/^[1-5]$/.test(move))throw Error('Choose launch level 1 to 5');const n=String(1+pick(5));points=move===n?7:1;outcome='Server launch level: '+n;},
       'super-gems':()=>{if(!/^[1-4]$/.test(move))throw Error('Choose gem 1 to 4');const n=String(1+pick(4));points=move===n?6:1;outcome='Hidden gem was '+n;},
       'original-777':()=>{if(move!=='spin')throw Error('Spin the reels');const triple=pick(4)===0;points=triple?8:2;outcome=triple?'777 JACKPOT':'Mixed reels';},
       megajackpot:()=>{if(!/^[1-3]$/.test(move))throw Error('Choose chest 1 to 3');points=1+pick(6);outcome='Chest '+move+' opened';},
       dragonvstiger:()=>{if(!exact(['dragon','tiger']))throw Error('Choose Dragon or Tiger');const side=pick(2)?'dragon':'tiger';points=move===side?5:0;outcome='Winner: '+side;},
       'lucky-bag':()=>{if(!/^[1-4]$/.test(move))throw Error('Choose bag 1 to 4');const bag=String(1+pick(4));points=move===bag?6:1;outcome='Lucky bag: '+bag;},
       'video-music':()=>{if(!/^[0-3]$/.test(move))throw Error('Choose a music answer');const answer=String(pick(4));points=move===answer?5:0;outcome='Correct option: '+answer;},
       pk:()=>{if(!exact(['rock','paper','scissors']))throw Error('Choose rock, paper or scissors');const rival=['rock','paper','scissors'][pick(3)];points=move===rival?1:((move==='rock'&&rival==='scissors')||(move==='paper'&&rival==='rock')||(move==='scissors'&&rival==='paper'))?4:0;outcome='Rival chose '+rival;},
       'super-winner':()=>{if(!/^(?:[1-9]|10)$/.test(move))throw Error('Pick target 1 to 10');const target=String(1+pick(10));points=move===target?8:1;outcome='Winner target: '+target;}
     };
     const play=rules[room.game_key];if(!play){await client.query('ROLLBACK');return res.status(400).json({error:'Unsupported game'});}
     try{play();}catch(e){await client.query('ROLLBACK');return res.status(400).json({error:e.message});}
     const score=Number(player.score)+points;
     await client.query("UPDATE multiplayer_game_players SET score=$3 WHERE room_id=$1 AND user_id=$2",[room.id,req.appUser.id,score]);
     await client.query("INSERT INTO multiplayer_game_events(room_id,user_id,event_type,payload) VALUES($1,$2,$3,$4::jsonb)",[room.id,req.appUser.id,eventType,JSON.stringify({move,points,score,outcome})]);
     const totals=await client.query("SELECT user_id,score FROM multiplayer_game_players WHERE room_id=$1 AND left_at IS NULL ORDER BY score DESC,joined_at ASC",[room.id]);
     const finished=score>=20;
     if(finished){
       await client.query("UPDATE multiplayer_game_rooms SET status='finished',finished_at=now() WHERE id=$1 AND status='active'",[room.id]);
       await client.query("INSERT INTO multiplayer_game_events(room_id,user_id,event_type,payload) VALUES($1,$2,'game_finished',$3::jsonb)",[room.id,req.appUser.id,JSON.stringify({winnerUserId:req.appUser.id,winnerScore:score})]);
     }
     await client.query('COMMIT');res.json({score,points,outcome,finished,target:20,leader:totals[0]});
   }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'Game action failed'});}
   finally{client.release();}
 });
 app.post('/api/multiplayer/rooms/:id/leave', auth, requireAppUser, async(req,res)=>{
   try{await pool.query('UPDATE multiplayer_game_players SET left_at=now(),ready=false WHERE room_id=$1 AND user_id=$2 AND left_at IS NULL',[req.params.id,req.appUser.id]);res.json({status:'left'});}
   catch(e){console.error(e);res.status(500).json({error:'Unable to leave game room'});}
 });

const port = Number(process.env.PORT || 3000);
pool.query(`

CREATE TABLE IF NOT EXISTS public.multiplayer_game_rooms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_key text NOT NULL, title text NOT NULL,
 host_user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
 max_players integer NOT NULL CHECK(max_players BETWEEN 2 AND 12),
 status text NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','active','finished','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_multiplayer_rooms_lobby ON public.multiplayer_game_rooms(status,game_key,created_at DESC);
CREATE TABLE IF NOT EXISTS public.multiplayer_game_players (
 room_id uuid NOT NULL REFERENCES public.multiplayer_game_rooms(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
 ready boolean NOT NULL DEFAULT false, score integer NOT NULL DEFAULT 0 CHECK(score>=0),
 joined_at timestamptz NOT NULL DEFAULT now(), left_at timestamptz,
 PRIMARY KEY(room_id,user_id)
);
CREATE TABLE IF NOT EXISTS public.multiplayer_game_events (
 id bigserial PRIMARY KEY, room_id uuid NOT NULL REFERENCES public.multiplayer_game_rooms(id) ON DELETE CASCADE,
 user_id uuid REFERENCES public.app_users(id) ON DELETE SET NULL,
 event_type text NOT NULL, payload jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_multiplayer_events_room ON public.multiplayer_game_events(room_id,id DESC);

CREATE TABLE IF NOT EXISTS public.royal_quiz_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  question text NOT NULL,
  choices jsonb NOT NULL,
  correct_index integer NOT NULL CHECK(correct_index BETWEEN 0 AND 3),
  expires_at timestamptz NOT NULL,
  answered_at timestamptz,
  selected_index integer,
  awarded_points integer NOT NULL DEFAULT 0 CHECK(awarded_points IN (0,10)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_royal_quiz_user_created ON public.royal_quiz_sessions(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS public.leaderboard_score_events (
  event_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  game text NOT NULL,
  points integer NOT NULL CHECK(points BETWEEN 1 AND 10000),
  occurred_at timestamptz NOT NULL,
  week_start date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_leaderboard_score_week ON public.leaderboard_score_events(week_start,user_id);
CREATE TABLE IF NOT EXISTS public.leaderboard_weekly_points (
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  points bigint NOT NULL DEFAULT 0 CHECK(points>=0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,week_start)
);
CREATE INDEX IF NOT EXISTS idx_leaderboard_weekly_rank ON public.leaderboard_weekly_points(week_start,points DESC);
CREATE TABLE IF NOT EXISTS public.leaderboard_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start date NOT NULL,
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  rank integer NOT NULL CHECK(rank BETWEEN 1 AND 5),
  points bigint NOT NULL,
  coins bigint NOT NULL CHECK(coins>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(week_start,rank),
  UNIQUE(week_start,user_id)
);

CREATE TABLE IF NOT EXISTS public.user_bans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  banned_by uuid NOT NULL REFERENCES public.app_users(id),
  reason text NOT NULL,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_bans_active ON public.user_bans(user_id, ends_at) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS public.friendships (user_low uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,user_high uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_low,user_high),CHECK(user_low < user_high));
CREATE TABLE IF NOT EXISTS public.friend_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),requester_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,recipient_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),created_at timestamptz NOT NULL DEFAULT now(),responded_at timestamptz,CHECK(requester_id <> recipient_id),UNIQUE(requester_id,recipient_id));
CREATE INDEX IF NOT EXISTS idx_friend_requests_recipient_pending ON public.friend_requests(recipient_id,created_at DESC) WHERE status='pending';
CREATE TABLE IF NOT EXISTS public.direct_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sender_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,recipient_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),created_at timestamptz NOT NULL DEFAULT now(),read_at timestamptz,CHECK(sender_id <> recipient_id));
CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_created ON public.direct_messages(sender_id,recipient_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_direct_messages_recipient_unread ON public.direct_messages(recipient_id,created_at DESC) WHERE read_at IS NULL;`).then(()=>console.log('Moderation schema ready')).catch(e=>{console.error('Moderation schema init failed:',e.message);process.exit(1);});
const server=app.listen(port, '0.0.0.0', ()=>console.log(`VOICE KING API listening on ${port}`));
process.on('SIGTERM',()=>server.close(()=>pool.end()));
process.on('SIGINT',()=>server.close(()=>pool.end()));