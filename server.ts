import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import sql from 'mssql';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import fs from 'fs';
import PDFDocument from 'pdfkit-table';
import dotenv from 'dotenv';

dotenv.config();



const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir)
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
    cb(null, uniqueSuffix + '-' + file.originalname)
  }
});
const upload = multer({ storage: storage });

const sqlConfig = {
  user: process.env.DB_USER || '',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'youmatter',
  server: process.env.DB_SERVER || 'localhost\\SQLEXPRESS',
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000
  },
  options: {
    encrypt: true, // For azure
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === 'true' // For local dev
  }
};

async function initDb() {
  try {
    let pool = await sql.connect(sqlConfig);
    console.log('Connected to MS SQL Server');

    // Create tables if they don't exist
    await pool.request().query(`
      -- Users table
      IF OBJECT_ID('users', 'U') IS NULL
      BEGIN
        CREATE TABLE users (
          id INT IDENTITY(1,1) PRIMARY KEY,
          username NVARCHAR(255) NOT NULL UNIQUE,
          email NVARCHAR(255) NOT NULL UNIQUE,
          password NVARCHAR(255) NOT NULL,
          dob NVARCHAR(255),
          name NVARCHAR(255),
          role NVARCHAR(255) DEFAULT 'user',
          created_at DATETIME DEFAULT GETDATE()
        )
      END
      ELSE
      BEGIN
        IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('users') AND name = 'dob')
        BEGIN
          ALTER TABLE users ADD dob NVARCHAR(255)
        END
        IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('users') AND name = 'name')
        BEGIN
          ALTER TABLE users ADD name NVARCHAR(255)
        END
      END
    `);

    await pool.request().query(`
      IF OBJECT_ID('blogs', 'U') IS NULL
      CREATE TABLE blogs (
        id INT IDENTITY(1,1) PRIMARY KEY,
        title NVARCHAR(255) NOT NULL,
        content NVARCHAR(MAX) NOT NULL,
        category NVARCHAR(100) DEFAULT 'General',
        author_id INT,
        created_at DATETIME DEFAULT GETDATE(),
        FOREIGN KEY (author_id) REFERENCES users(id)
      )
    `);

    await pool.request().query(`
      IF OBJECT_ID('feedback', 'U') IS NULL
      CREATE TABLE feedback (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT,
        message NVARCHAR(MAX) NOT NULL,
        created_at DATETIME DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `);

    await pool.request().query(`
      IF OBJECT_ID('music', 'U') IS NULL
      CREATE TABLE music (
        id INT IDENTITY(1,1) PRIMARY KEY,
        title NVARCHAR(255) NOT NULL,
        artist NVARCHAR(255) NOT NULL,
        category NVARCHAR(100) DEFAULT 'General',
        file_url NVARCHAR(255) NOT NULL,
        created_at DATETIME DEFAULT GETDATE()
      )
    `);

    await pool.request().query(`
      IF OBJECT_ID('games', 'U') IS NULL
      CREATE TABLE games (
        id INT IDENTITY(1,1) PRIMARY KEY,
        title NVARCHAR(255) NOT NULL,
        description NVARCHAR(MAX) NOT NULL,
        game_url NVARCHAR(255),
        created_at DATETIME DEFAULT GETDATE()
      )
    `);

    await pool.request().query(`
      IF OBJECT_ID('favourite_music', 'U') IS NULL
      CREATE TABLE favourite_music (
        id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL,
        music_id INT NOT NULL,
        created_at DATETIME DEFAULT GETDATE(),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (music_id) REFERENCES music(id),
        CONSTRAINT UQ_User_Music UNIQUE(user_id, music_id)
      )
    `);

    // Insert default admin if not exists
    const adminCheck = await pool.request()
      .input('role', sql.NVarChar, 'admin')
      .query('SELECT * FROM users WHERE role = @role');
    
    if (adminCheck.recordset.length === 0) {
      const hashedPassword = bcrypt.hashSync('admin123', 10);
      await pool.request()
        .input('username', sql.NVarChar, 'admin')
        .input('email', sql.NVarChar, 'admin@youmatter.com')
        .input('password', sql.NVarChar, hashedPassword)
        .input('dob', sql.NVarChar, '1990-01-01')
        .input('role', sql.NVarChar, 'admin')
        .query('INSERT INTO users (username, email, password, dob, role) VALUES (@username, @email, @password, @dob, @role)');
    }

    console.log('Database initialized successfully');
  } catch (error) {
    console.error('Error initializing database:', error);
  }
}



const JWT_SECRET = process.env.JWT_SECRET || 'youmatter-secret-key-123';

let pool: sql.ConnectionPool;

async function startServer() {
  try {
    // Stage 1: Ensure Database Exists
    const masterConfig = { ...sqlConfig, database: 'master' };
    const tempPool = await new sql.ConnectionPool(masterConfig).connect();
    try {
      await tempPool.request().query(`CREATE DATABASE [${sqlConfig.database}]`);
      console.log(`Database ${sqlConfig.database} created.`);
    } catch (dbErr: any) {
      if (dbErr.number === 1801 || dbErr.number === 2714) {
        console.log(`Database ${sqlConfig.database} already exists.`);
      } else {
        throw dbErr;
      }
    }
    await tempPool.close();

    // Stage 2: Initialize Tables
    pool = await new sql.ConnectionPool(sqlConfig).connect();
    await initDb();
    console.log('MS SQL Server Connection Established');
  } catch (err) {
    console.error('Failed to connect to SQL Server:', err);
    process.exit(1);
  }





  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  app.post('/api/auth/register', async (req, res) => {
    const { username, email, password, dob } = req.body;
    
    // Backend Validation
    if (!password || password.length < 8 || !/(?=.*[a-z])/.test(password) || !/(?=.*[A-Z])/.test(password) || !/(?=.*\d)/.test(password)) {
      return res.status(400).json({ error: 'Password does not meet requirements' });
    }

    const dobDate = new Date(dob);
    const today = new Date();
    let age = today.getFullYear() - dobDate.getFullYear();
    const m = today.getMonth() - dobDate.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dobDate.getDate())) {
      age--;
    }

    if (age < 15) {
      return res.status(400).json({ error: 'You must be at least 15 years old to register' });
    }

    try {
      const hashedPassword = bcrypt.hashSync(password, 10);
      const result = await pool.request()
        .input('username', sql.NVarChar, username)
        .input('email', sql.NVarChar, email)
        .input('password', sql.NVarChar, hashedPassword)
        .input('dob', sql.NVarChar, dob)
        .query('INSERT INTO users (username, email, password, dob) OUTPUT INSERTED.id VALUES (@username, @email, @password, @dob)');
      
      const userId = result.recordset[0].id;
      const token = jwt.sign({ id: userId, role: 'user' }, JWT_SECRET, { expiresIn: '24h' });
      res.json({ token, user: { id: userId, username, email, role: 'user' } });
    } catch (error: any) {
      if (error.number === 2627 || error.number === 2601) { // Unique constraint violation in MS SQL
        res.status(400).json({ error: 'Username or email already exists' });
      } else {
        console.error('Registration error:', error);
        res.status(500).json({ error: 'Registration failed' });
      }
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    try {
      const result = await pool.request()
        .input('username', sql.NVarChar, username)
        .query('SELECT * FROM users WHERE username = @username');
      
      const user = result.recordset[0];
      
      if (user && bcrypt.compareSync(password, user.password)) {
        const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
        res.json({ token, user: { id: user.id, username: user.username, email: user.email, role: user.role } });
      } else {
        res.status(401).json({ error: 'Invalid credentials' });
      }
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ error: 'Login failed' });
    }

  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    const { email } = req.body;
    try {
      const result = await pool.request()
        .input('email', sql.NVarChar, email)
        .query('SELECT * FROM users WHERE email = @email');
      
      if (result.recordset.length > 0) {
        res.json({ message: 'Password reset link sent to your email.' });
      } else {
        res.status(404).json({ error: 'Email not found' });
      }
    } catch (error) {
      res.status(500).json({ error: 'Check failed' });
    }
  });

  // Middleware to verify JWT
  const authenticateToken = (req: any, res: any, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token == null) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) return res.sendStatus(403);
      req.user = user;
      next();
    });
  };

  app.get('/api/user/profile', authenticateToken, async (req: any, res) => {
    try {
      const result = await pool.request()
        .input('id', sql.Int, req.user.id)
        .query('SELECT id, username, email, dob, role FROM users WHERE id = @id');
      res.json(result.recordset[0]);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch profile' });
    }
  });

  app.put('/api/user/profile', authenticateToken, async (req: any, res) => {
    const { username, email, dob } = req.body;
    try {
      await pool.request()
        .input('username', sql.NVarChar, username)
        .input('email', sql.NVarChar, email)
        .input('dob', sql.NVarChar, dob)
        .input('id', sql.Int, req.user.id)
        .query('UPDATE users SET username = @username, email = @email, dob = @dob WHERE id = @id');
      res.json({ message: 'Profile updated successfully' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to update profile' });
    }
  });



  app.get('/api/blogs', async (req, res) => {
    try {
      const result = await pool.request().query(`
        SELECT blogs.*, users.username as author 
        FROM blogs 
        JOIN users ON blogs.author_id = users.id 
        ORDER BY created_at DESC
      `);
      res.json(result.recordset);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch blogs' });
    }
  });

  app.post('/api/blogs', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { title, content, category } = req.body;
    try {
      const result = await pool.request()
        .input('title', sql.NVarChar, title)
        .input('content', sql.NVarChar, content)
        .input('category', sql.NVarChar, category || 'General')
        .input('author_id', sql.Int, req.user.id)
        .query('INSERT INTO blogs (title, content, category, author_id) OUTPUT INSERTED.id VALUES (@title, @content, @category, @author_id)');
      res.json({ id: result.recordset[0].id, title, content, category });
    } catch (error) {
      res.status(500).json({ error: 'Failed to create blog' });
    }
  });

  app.delete('/api/blogs/:id', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    try {
      await pool.request()
        .input('id', sql.Int, req.params.id)
        .query('DELETE FROM blogs WHERE id = @id');
      res.json({ message: 'Blog deleted' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete blog' });
    }
  });

  app.post('/api/feedback', authenticateToken, async (req: any, res) => {
    const { message } = req.body;
    try {
      await pool.request()
        .input('user_id', sql.Int, req.user.id)
        .input('message', sql.NVarChar, message)
        .query('INSERT INTO feedback (user_id, message) VALUES (@user_id, @message)');
      res.json({ message: 'Feedback submitted successfully' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to submit feedback' });
    }
  });

  app.get('/api/feedback', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    try {
      const result = await pool.request().query(`
        SELECT feedback.*, users.username 
        FROM feedback 
        JOIN users ON feedback.user_id = users.id 
        ORDER BY created_at DESC
      `);
      res.json(result.recordset);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch feedback' });
    }
  });



  // Serve uploaded files
  app.use('/uploads', express.static(uploadDir));

  // Music Routes
  app.get('/api/music', async (req, res) => {
    try {
      const result = await pool.request().query('SELECT * FROM music ORDER BY created_at DESC');
      res.json(result.recordset);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch music' });
    }
  });

  app.post('/api/music', authenticateToken, upload.single('audio'), async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { title, artist, category } = req.body;
    const file_url = req.file ? `/uploads/${req.file.filename}` : '';
    if (!file_url) return res.status(400).json({ error: 'Audio file is required' });

    try {
      const result = await pool.request()
        .input('title', sql.NVarChar, title)
        .input('artist', sql.NVarChar, artist)
        .input('category', sql.NVarChar, category || 'General')
        .input('file_url', sql.NVarChar, file_url)
        .query('INSERT INTO music (title, artist, category, file_url) OUTPUT INSERTED.id VALUES (@title, @artist, @category, @file_url)');
      res.json({ id: result.recordset[0].id, title, artist, category, file_url });
    } catch (error) {
      res.status(500).json({ error: 'Failed to add music' });
    }
  });

  app.delete('/api/music/:id', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    try {
      await pool.request()
        .input('id', sql.Int, req.params.id)
        .query('DELETE FROM music WHERE id = @id');
      res.json({ message: 'Music deleted' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete music' });
    }
  });

  // Favourite Music Routes
  app.get('/api/music/favourites', authenticateToken, async (req: any, res) => {
    try {
      const result = await pool.request()
        .input('user_id', sql.Int, req.user.id)
        .query(`
          SELECT m.* FROM music m
          JOIN favourite_music fm ON m.id = fm.music_id
          WHERE fm.user_id = @user_id
          ORDER BY fm.created_at DESC
        `);
      res.json(result.recordset);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch favourites' });
    }
  });

  app.post('/api/music/favourites/:id', authenticateToken, async (req: any, res) => {
    try {
      await pool.request()
        .input('user_id', sql.Int, req.user.id)
        .input('music_id', sql.Int, req.params.id)
        .query('INSERT INTO favourite_music (user_id, music_id) VALUES (@user_id, @music_id)');
      res.json({ message: 'Added to favourites' });
    } catch (e: any) {
      if (e.number === 2627 || e.number === 2601) {
        res.status(400).json({ error: 'Already in favourites' });
      } else {
        res.status(500).json({ error: 'Failed to add to favourites' });
      }
    }
  });

  app.delete('/api/music/favourites/:id', authenticateToken, async (req: any, res) => {
    try {
      await pool.request()
        .input('user_id', sql.Int, req.user.id)
        .input('music_id', sql.Int, req.params.id)
        .query('DELETE FROM favourite_music WHERE user_id = @user_id AND music_id = @music_id');
      res.json({ message: 'Removed from favourites' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to remove from favourites' });
    }
  });

  // Games Routes
  app.get('/api/games', async (req, res) => {
    try {
      const result = await pool.request().query('SELECT * FROM games ORDER BY created_at DESC');
      res.json(result.recordset);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch games' });
    }
  });

  app.post('/api/games', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { title, description, game_url } = req.body;
    try {
      const result = await pool.request()
        .input('title', sql.NVarChar, title)
        .input('description', sql.NVarChar, description)
        .input('game_url', sql.NVarChar, game_url || '')
        .query('INSERT INTO games (title, description, game_url) OUTPUT INSERTED.id VALUES (@title, @description, @game_url)');
      res.json({ id: result.recordset[0].id, title, description, game_url });
    } catch (error) {
      res.status(500).json({ error: 'Failed to add game' });
    }
  });

  app.delete('/api/games/:id', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    try {
      await pool.request()
        .input('id', sql.Int, req.params.id)
        .query('DELETE FROM games WHERE id = @id');
      res.json({ message: 'Game deleted' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete game' });
    }
  });



  // Reports Route
  app.get('/api/reports/:table', authenticateToken, async (req: any, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const table = req.params.table;
    const allowedTables = ['users', 'blogs', 'feedback', 'music', 'games'];
    if (!allowedTables.includes(table)) return res.status(400).json({ error: 'Invalid table' });

    const request = pool.request();
    let query = '';

    if (table === 'feedback') {
      query = `SELECT feedback.*, users.username FROM feedback JOIN users ON feedback.user_id = users.id WHERE 1=1`;
      if (req.query.startDate) {
        query += ` AND feedback.created_at >= @startDate`;
        request.input('startDate', sql.NVarChar, req.query.startDate);
      }
      if (req.query.endDate) {
        query += ` AND feedback.created_at <= @endDate`;
        request.input('endDate', sql.NVarChar, req.query.endDate + ' 23:59:59');
      }
      if (req.query.user_id) {
        query += ` AND feedback.user_id = @user_id`;
        request.input('user_id', sql.Int, req.query.user_id);
      }
    } else if (table === 'blogs') {
      query = `SELECT blogs.*, users.username as author FROM blogs JOIN users ON blogs.author_id = users.id WHERE 1=1`;
      if (req.query.startDate) {
        query += ` AND blogs.created_at >= @startDate`;
        request.input('startDate', sql.NVarChar, req.query.startDate);
      }
      if (req.query.endDate) {
        query += ` AND blogs.created_at <= @endDate`;
        request.input('endDate', sql.NVarChar, req.query.endDate + ' 23:59:59');
      }
      if (req.query.category) {
        query += ` AND blogs.category = @category`;
        request.input('category', sql.NVarChar, req.query.category);
      }
    } else {
      query = `SELECT * FROM ${table} WHERE 1=1`;
      if (req.query.startDate) {
        query += ` AND created_at >= @startDate`;
        request.input('startDate', sql.NVarChar, req.query.startDate);
      }
      if (req.query.endDate) {
        query += ` AND created_at <= @endDate`;
        request.input('endDate', sql.NVarChar, req.query.endDate + ' 23:59:59');
      }
      if (table === 'music' && req.query.artist) {
        query += ` AND artist LIKE @artist`;
        request.input('artist', sql.NVarChar, `%${req.query.artist}%`);
      }
      if (table === 'music' && req.query.category) {
        query += ` AND category = @category`;
        request.input('category', sql.NVarChar, req.query.category);
      }
    }

    query += ` ORDER BY created_at DESC`;

    try {
      const result = await request.query(query);
      res.json(result.recordset);
    } catch (err: any) {
      console.error('Report error:', err);
      res.status(500).json({ error: err.message });
    }
  });


  app.post('/api/reports/pdf', authenticateToken, async (req: any, res) => {

    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    
    const { reportTable, reportData } = req.body;
    
    try {
      const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
      
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename=YouMatter_${reportTable}_Report.pdf`);
      
      doc.pipe(res);
      
      const pageWidth = doc.page.width;
      const pageHeight = doc.page.height;

      // Header
      doc.fontSize(24).fillColor('#f43f5e').text('YouMatter', { align: 'center' });
      doc.moveDown(0.5);
      doc.fontSize(14).fillColor('#57534e').text(`${reportTable.toUpperCase()} REPORT`, { align: 'center' });
      doc.moveDown(2);

      if (reportData && reportData.length > 0) {
        const headers = Object.keys(reportData[0]).map(key => key.replace('_', ' ').toUpperCase());
        const rows = reportData.map((row: any) => Object.values(row).map(val => String(val)));

        const table = {
          headers: headers,
          rows: rows,
        };

        const tableWidth = pageWidth - 60; // 30 margin on each side
        const startX = (pageWidth - tableWidth) / 2;

        await doc.table(table, {
          width: tableWidth,
          x: startX,
          prepareHeader: () => doc.font('Helvetica-Bold').fontSize(10).fillColor('#f43f5e'),
          prepareRow: (row, indexColumn, indexRow, rectRow, rectCell) => {
            doc.font('Helvetica').fontSize(10).fillColor('#57534e');
            return doc;
          },
        });
      } else {
        doc.fontSize(12).text('No data available for the selected filters.', { align: 'center' });
      }

      // Add footer to all pages
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        const bottom = pageHeight - 50;
        const originalBottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.fontSize(10).fillColor('#a8a29c').text(`© ${new Date().getFullYear()} YouMatter. All rights reserved.`, 0, bottom, { align: 'center', width: pageWidth });
        doc.page.margins.bottom = originalBottomMargin;
      }

      doc.flushPages();
      doc.end();
    } catch (err: any) {
      console.error('PDF Generation Error:', err);
      res.status(500).json({ error: 'Failed to generate PDF' });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
