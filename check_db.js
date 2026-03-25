import sql from 'mssql';
import dotenv from 'dotenv';
dotenv.config();

const config = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    server: process.env.DB_SERVER,
    database: 'master',
    options: {
        encrypt: false,
        trustServerCertificate: true
    }
};

async function reset() {
    try {
        let pool = await sql.connect(config);
        console.log("Connected to master");
        
        await pool.request().query("ALTER DATABASE youmatter SET SINGLE_USER WITH ROLLBACK IMMEDIATE");
        await pool.request().query("DROP DATABASE youmatter");
        console.log("Dropped 'youmatter' database.");
        
        await pool.close();
    } catch (err) {
        console.error("Reset failed:", err);
    }
}

reset();
