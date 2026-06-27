import serverless from 'serverless-http';
import { app } from '../../server';

// Wrap Express app for Netlify Serverless execution
export const handler = serverless(app);
