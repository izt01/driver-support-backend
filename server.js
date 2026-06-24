require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

// CORS設定
const allowedOrigins = [
  'https://izt01.github.io',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://localhost:3001'
];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  }
}));
app.use(express.json());

// DB接続
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// DB初期化
async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS sales (
        id SERIAL PRIMARY KEY,
        date DATE NOT NULL,
        amount INTEGER NOT NULL,
        memo TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS rides (
        id SERIAL PRIMARY KEY,
        date DATE NOT NULL,
        pickup_address TEXT NOT NULL,
        pickup_lat DECIMAL(10,7),
        pickup_lng DECIMAL(10,7),
        pickup_region TEXT,
        dropoff_address TEXT NOT NULL,
        dropoff_lat DECIMAL(10,7),
        dropoff_lng DECIMAL(10,7),
        dropoff_region TEXT,
        fare INTEGER NOT NULL,
        passenger_count INTEGER DEFAULT 1,
        memo TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    console.log('DB initialized');
  } finally {
    client.release();
  }
}

// ==================== SALES API ====================

// 売上一覧取得
app.get('/api/sales', async (req, res) => {
  try {
    const { start, end } = req.query;
    let query = 'SELECT * FROM sales';
    const params = [];
    if (start && end) {
      query += ' WHERE date BETWEEN $1 AND $2';
      params.push(start, end);
    }
    query += ' ORDER BY date DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 売上追加
app.post('/api/sales', async (req, res) => {
  try {
    const { date, amount, memo } = req.body;
    const result = await pool.query(
      'INSERT INTO sales (date, amount, memo) VALUES ($1, $2, $3) RETURNING *',
      [date, amount, memo || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 売上削除
app.delete('/api/sales/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM sales WHERE id = $1', [req.params.id]);
    res.json({ message: 'deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 月別売上集計
app.get('/api/sales/monthly', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        TO_CHAR(date, 'YYYY-MM') AS month,
        SUM(amount) AS total,
        COUNT(*) AS days,
        ROUND(AVG(amount)) AS avg_daily
      FROM sales
      GROUP BY month
      ORDER BY month DESC
      LIMIT 12
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 期間比較
app.get('/api/sales/compare', async (req, res) => {
  try {
    const { period1_start, period1_end, period2_start, period2_end } = req.query;
    const [p1, p2] = await Promise.all([
      pool.query(
        'SELECT SUM(amount) AS total, COUNT(*) AS days FROM sales WHERE date BETWEEN $1 AND $2',
        [period1_start, period1_end]
      ),
      pool.query(
        'SELECT SUM(amount) AS total, COUNT(*) AS days FROM sales WHERE date BETWEEN $1 AND $2',
        [period2_start, period2_end]
      )
    ]);
    res.json({
      period1: { start: period1_start, end: period1_end, ...p1.rows[0] },
      period2: { start: period2_start, end: period2_end, ...p2.rows[0] }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== RIDES API ====================

// 乗降記録一覧
app.get('/api/rides', async (req, res) => {
  try {
    const { start, end } = req.query;
    let query = 'SELECT * FROM rides';
    const params = [];
    if (start && end) {
      query += ' WHERE date BETWEEN $1 AND $2';
      params.push(start, end);
    }
    query += ' ORDER BY date DESC, created_at DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 乗降記録追加
app.post('/api/rides', async (req, res) => {
  try {
    const {
      date, fare, passenger_count, memo,
      pickup_address, pickup_lat, pickup_lng, pickup_region,
      dropoff_address, dropoff_lat, dropoff_lng, dropoff_region
    } = req.body;
    const result = await pool.query(
      `INSERT INTO rides
        (date, pickup_address, pickup_lat, pickup_lng, pickup_region,
         dropoff_address, dropoff_lat, dropoff_lng, dropoff_region,
         fare, passenger_count, memo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [date, pickup_address, pickup_lat, pickup_lng, pickup_region,
       dropoff_address, dropoff_lat, dropoff_lng, dropoff_region,
       fare, passenger_count || 1, memo || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 乗降記録削除
app.delete('/api/rides/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM rides WHERE id = $1', [req.params.id]);
    res.json({ message: 'deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 地域別分析
app.get('/api/rides/region-stats', async (req, res) => {
  try {
    const { start, end } = req.query;
    const params = [];
    let where = '';
    if (start && end) {
      where = 'WHERE date BETWEEN $1 AND $2';
      params.push(start, end);
    }

    const [pickupStats, dropoffStats] = await Promise.all([
      pool.query(`
        SELECT
          pickup_region AS region,
          COUNT(*) AS pickup_count,
          SUM(passenger_count) AS total_passengers,
          SUM(fare) AS total_fare
        FROM rides ${where}
        GROUP BY pickup_region
        ORDER BY pickup_count DESC
      `, params),
      pool.query(`
        SELECT
          dropoff_region AS region,
          COUNT(*) AS dropoff_count,
          SUM(fare) AS total_fare
        FROM rides ${where}
        GROUP BY dropoff_region
        ORDER BY dropoff_count DESC
      `, params)
    ]);

    res.json({
      pickup: pickupStats.rows,
      dropoff: dropoffStats.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== ROUTE OPTIMIZER API ====================

// ルート最適化（巡回セールスマン問題の簡易解）
app.post('/api/route/optimize', async (req, res) => {
  try {
    const { passengers } = req.body;
    // passengers: [{ name, pickup: {lat,lng,address}, dropoff: {lat,lng,address}, fare }]

    if (!passengers || passengers.length === 0) {
      return res.status(400).json({ error: '乗客情報が必要です' });
    }

    // 最近傍法による簡易ルート最適化
    // 現在地（最初の乗客の乗車地点を起点として計算）
    const optimizedOrder = nearestNeighborRoute(passengers);

    res.json({
      optimized: optimizedOrder,
      total_fare: passengers.reduce((sum, p) => sum + (p.fare || 0), 0),
      stops: buildStopSequence(optimizedOrder)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 最近傍法でルートを最適化
function nearestNeighborRoute(passengers) {
  if (passengers.length <= 1) return passengers;

  // 全乗客を拾ってから降ろす順序を最適化
  // 簡易：pickup順→dropoff順を距離ベースで並び替え
  const remaining = [...passengers];
  const ordered = [];
  let current = { lat: passengers[0].pickup.lat, lng: passengers[0].pickup.lng };

  while (remaining.length > 0) {
    let minDist = Infinity;
    let minIdx = 0;
    remaining.forEach((p, i) => {
      const d = distance(current, p.pickup);
      if (d < minDist) { minDist = d; minIdx = i; }
    });
    ordered.push(remaining[minIdx]);
    current = remaining[minIdx].dropoff;
    remaining.splice(minIdx, 1);
  }
  return ordered;
}

function buildStopSequence(ordered) {
  const stops = [];
  // まず全員を乗せてから順番に降ろす（タクシー相乗り想定）
  ordered.forEach((p, i) => {
    stops.push({ type: 'pickup', index: i + 1, passenger: p.name, address: p.pickup.address, lat: p.pickup.lat, lng: p.pickup.lng });
  });
  ordered.forEach((p, i) => {
    stops.push({ type: 'dropoff', index: i + 1, passenger: p.name, address: p.dropoff.address, lat: p.dropoff.lat, lng: p.dropoff.lng, fare: p.fare });
  });
  return stops;
}

// ハバーサイン距離計算
function distance(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// ヘルスチェック
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

initDB().then(() => {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}).catch(err => {
  console.error('DB init failed:', err);
  process.exit(1);
});
