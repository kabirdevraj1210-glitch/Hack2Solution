import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import {
  initialTransactions,
  previousMonthTransactions,
  initialBudgets,
} from './src/data/mockData';
import { Transaction, Budget, ScenarioType } from './src/types';
import {
  analyzeFinancialData,
  generateMonthlyReport,
  detectUnusualSpending,
  analyzeBudgets,
  chatWithAI,
} from './server/geminiService';

dotenv.config();

let currentTransactions: Transaction[] = [...initialTransactions];
let currentPrevTransactions: Transaction[] = [...previousMonthTransactions];
let currentBudgets: Budget[] = [...initialBudgets];

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // --- REST Data APIs ---

  // Get transactions
  app.get('/api/transactions', (req, res) => {
    res.json({
      transactions: currentTransactions,
      previousMonthTransactions: currentPrevTransactions,
    });
  });

  // Create transaction
  app.post('/api/transactions', (req, res) => {
    const { title, amount, type, category, date, time, paymentMethod, notes } = req.body;
    if (!title || !amount || !type || !category) {
      return res.status(400).json({ error: 'Title, amount, type, and category are required.' });
    }

    const newTx: Transaction = {
      id: `tx-${Date.now()}`,
      title,
      amount: Number(amount),
      type,
      category,
      date: date || new Date().toISOString().split('T')[0],
      time: time || '12:00 PM',
      paymentMethod: paymentMethod || 'UPI',
      notes,
    };

    currentTransactions.unshift(newTx);
    res.status(201).json(newTx);
  });

  // Edit transaction
  app.put('/api/transactions/:id', (req, res) => {
    const { id } = req.params;
    const index = currentTransactions.findIndex((t) => t.id === id);
    if (index === -1) {
      return res.status(404).json({ error: 'Transaction not found.' });
    }

    currentTransactions[index] = {
      ...currentTransactions[index],
      ...req.body,
      amount: req.body.amount ? Number(req.body.amount) : currentTransactions[index].amount,
    };

    res.json(currentTransactions[index]);
  });

  // Delete transaction
  app.delete('/api/transactions/:id', (req, res) => {
    const { id } = req.params;
    currentTransactions = currentTransactions.filter((t) => t.id !== id);
    res.json({ success: true, id });
  });

  // Get budgets
  app.get('/api/budgets', (req, res) => {
    res.json(currentBudgets);
  });

  // Upsert budget
  app.post('/api/budgets', (req, res) => {
    const { category, allocated } = req.body;
    if (!category || !allocated) {
      return res.status(400).json({ error: 'Category and allocated amount are required.' });
    }

    const existingIdx = currentBudgets.findIndex((b) => b.category === category);
    if (existingIdx !== -1) {
      currentBudgets[existingIdx].allocated = Number(allocated);
      return res.json(currentBudgets[existingIdx]);
    } else {
      const newB: Budget = {
        id: `b-${Date.now()}`,
        category,
        allocated: Number(allocated),
        period: 'monthly',
      };
      currentBudgets.push(newB);
      return res.status(201).json(newB);
    }
  });

  // Delete budget
  app.delete('/api/budgets/:id', (req, res) => {
    const { id } = req.params;
    currentBudgets = currentBudgets.filter((b) => b.id !== id);
    res.json({ success: true, id });
  });

  // Seed / Reset test scenario
  app.post('/api/seed', (req, res) => {
    const scenario: ScenarioType = req.body.scenario || 'normal';

    switch (scenario) {
      case 'normal':
        currentTransactions = [...initialTransactions];
        currentPrevTransactions = [...previousMonthTransactions];
        currentBudgets = [...initialBudgets];
        break;

      case 'high_spending':
        currentTransactions = [
          ...initialTransactions,
          {
            id: 'tx-high-1',
            title: 'Luxury Designer Watch',
            amount: 48000,
            type: 'expense',
            category: 'Shopping',
            date: '2026-10-24',
            time: '04:00 PM',
            paymentMethod: 'Card',
            notes: 'High single expenditure',
          },
          {
            id: 'tx-high-2',
            title: '5-Star Resort Weekend',
            amount: 32000,
            type: 'expense',
            category: 'Travel',
            date: '2026-10-22',
            time: '12:00 PM',
            paymentMethod: 'Card',
          },
        ];
        currentPrevTransactions = [...previousMonthTransactions];
        currentBudgets = [...initialBudgets];
        break;

      case 'budget_exceeded':
        currentTransactions = [
          {
            id: 'tx-ex-1',
            title: 'Gourmet Dining Outings',
            amount: 7800,
            type: 'expense',
            category: 'Food',
            date: '2026-10-20',
            time: '08:00 PM',
            paymentMethod: 'Card',
          },
          {
            id: 'tx-ex-2',
            title: 'Electronics Mall Purchase',
            amount: 8500,
            type: 'expense',
            category: 'Shopping',
            date: '2026-10-18',
            time: '03:00 PM',
            paymentMethod: 'Card',
          },
          {
            id: 'tx-ex-3',
            title: 'Uber Outstation Cabs',
            amount: 3200,
            type: 'expense',
            category: 'Travel',
            date: '2026-10-15',
            time: '09:00 AM',
            paymentMethod: 'UPI',
          },
        ];
        currentPrevTransactions = [...previousMonthTransactions];
        currentBudgets = [
          { id: 'b-1', category: 'Food', allocated: 5000, period: 'monthly' },
          { id: 'b-2', category: 'Shopping', allocated: 3000, period: 'monthly' },
          { id: 'b-3', category: 'Travel', allocated: 2000, period: 'monthly' },
        ];
        break;

      case 'missing_prev_month':
        currentTransactions = [...initialTransactions];
        currentPrevTransactions = [];
        currentBudgets = [...initialBudgets];
        break;

      case 'empty_account':
        currentTransactions = [];
        currentPrevTransactions = [];
        currentBudgets = [...initialBudgets];
        break;

      default:
        currentTransactions = [...initialTransactions];
        currentPrevTransactions = [...previousMonthTransactions];
        currentBudgets = [...initialBudgets];
        break;
    }

    res.json({
      success: true,
      scenario,
      transactionsCount: currentTransactions.length,
      budgetsCount: currentBudgets.length,
    });
  });

  // --- Required AI Endpoints ---

  // 1. POST /api/ai/analyze
  app.post('/api/ai/analyze', async (req, res) => {
    try {
      const txs = req.body.transactions || currentTransactions;
      const bgs = req.body.budgets || currentBudgets;
      const prev = req.body.prevTransactions || currentPrevTransactions;

      const result = await analyzeFinancialData(txs, bgs, prev);
      res.json(result);
    } catch (error: any) {
      console.error('Error in /api/ai/analyze:', error);
      res.status(500).json({ error: 'Failed to analyze financial data.' });
    }
  });

  // 2. POST /api/ai/monthly-report
  app.post('/api/ai/monthly-report', async (req, res) => {
    try {
      const txs = req.body.transactions || currentTransactions;
      const bgs = req.body.budgets || currentBudgets;
      const prev = req.body.prevTransactions || currentPrevTransactions;
      const month = req.body.month || 'October 2026';

      const result = await generateMonthlyReport(txs, bgs, prev, month);
      res.json(result);
    } catch (error: any) {
      console.error('Error in /api/ai/monthly-report:', error);
      res.status(500).json({ error: 'Failed to generate monthly report.' });
    }
  });

  // 3. POST /api/ai/unusual-spending
  app.post('/api/ai/unusual-spending', async (req, res) => {
    try {
      const txs = req.body.transactions || currentTransactions;
      const result = await detectUnusualSpending(txs);
      res.json(result);
    } catch (error: any) {
      console.error('Error in /api/ai/unusual-spending:', error);
      res.status(500).json({ error: 'Failed to detect unusual spending.' });
    }
  });

  // 4. POST /api/ai/budget-analysis
  app.post('/api/ai/budget-analysis', async (req, res) => {
    try {
      const txs = req.body.transactions || currentTransactions;
      const bgs = req.body.budgets || currentBudgets;
      const result = await analyzeBudgets(txs, bgs);
      res.json(result);
    } catch (error: any) {
      console.error('Error in /api/ai/budget-analysis:', error);
      res.status(500).json({ error: 'Failed to analyze budgets.' });
    }
  });

  // 5. POST /api/ai/chat
  app.post('/api/ai/chat', async (req, res) => {
    try {
      const { message, history } = req.body;
      if (!message) {
        return res.status(400).json({ error: 'Message parameter is required.' });
      }

      const txs = req.body.transactions || currentTransactions;
      const bgs = req.body.budgets || currentBudgets;
      const prev = req.body.prevTransactions || currentPrevTransactions;

      const reply = await chatWithAI(
        message,
        history || [],
        txs,
        bgs,
        prev
      );

      res.json(reply);
    } catch (error: any) {
      console.error('Error in /api/ai/chat:', error);
      res.status(500).json({
        text: 'I ran into an error processing your query. Please try asking again.',
      });
    }
  });

  // Vite integration
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PennyWise Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
