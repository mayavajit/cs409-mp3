module.exports = function (router) {
    const express = require('express');
    const User = require('../models/user');
    const Task = require('../models/task');
    
    // Create a new router for this module to avoid conflicts
    const usersRouter = express.Router();
    
    // Mounted under /api/users in routes/index.js, so use collection root here
    const usersRoute = usersRouter.route('/');
    const usersIdRoute = usersRouter.route('/:id');

    // GET /api/users -> list all users with query params
    usersRoute.get(async function (req, res) {
        // Expect JSON-encoded query params: where, sort, select
        // Numeric params: skip, limit; Flag: count
        const safeParse = (value) => {
            if (value === undefined) return undefined;
            try { return JSON.parse(value); } catch (e) { return { __parse_error: e.message }; }
        };

        const whereObj = safeParse(req.query.where);
        const sortObj = safeParse(req.query.sort);
        const selectObj = safeParse(req.query.select);

        if (whereObj && whereObj.__parse_error) {
            return res.status(400).json({ message: 'Invalid JSON for where: ' + whereObj.__parse_error, data: {} });
        }
        if (sortObj && sortObj.__parse_error) {
            return res.status(400).json({ message: 'Invalid JSON for sort: ' + sortObj.__parse_error, data: {} });
        }
        if (selectObj && selectObj.__parse_error) {
            return res.status(400).json({ message: 'Invalid JSON for select: ' + selectObj.__parse_error, data: {} });
        }

        const skip = req.query.skip !== undefined ? parseInt(req.query.skip, 10) : undefined;
        const limit = req.query.limit !== undefined ? parseInt(req.query.limit, 10) : undefined; // unlimited by default for users
        const count = req.query.count !== undefined ? String(req.query.count).toLowerCase() === 'true' : false;

        if (req.query.skip !== undefined && Number.isNaN(skip)) {
            return res.status(400).json({ message: 'Invalid skip value', data: {} });
        }
        if (req.query.limit !== undefined && Number.isNaN(limit)) {
            return res.status(400).json({ message: 'Invalid limit value', data: {} });
        }

        try {
            if (count) {
                const total = await User.countDocuments(whereObj || {});
                return res.json({ message: 'OK', data: total });
            }

            let query = User.find(whereObj || {});
            if (sortObj) query = query.sort(sortObj);
            if (selectObj) query = query.select(selectObj);
            if (typeof skip === 'number') query = query.skip(skip);
            if (typeof limit === 'number') query = query.limit(limit);

            const users = await query.exec();
            res.json({ message: 'OK', data: users });
        } catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    // POST /api/users -> create a new user
    usersRoute.post(async function (req, res) {
        try {
            const { name, email, pendingTasks } = req.body;
            if (!name || !email) {
                return res.status(400).json({ message: 'Name and email are required', data: {} });
            }
            //if email is not a valid email (doesn't contain @ and .), return 400
            if (!email.includes('@') || !email.includes('.')) {
                return res.status(400).json({ message: 'Invalid email', data: {} });
            }
            //multiple users cannot have the same email
            const existingUser = await User.findOne({ email });
            if (existingUser) {
                return res.status(400).json({ message: 'User with this email already exists', data: {} });
            }
            const user = new User({
                name,
                email,
                pendingTasks: Array.isArray(pendingTasks) ? pendingTasks : [],
                dateCreated: new Date()
            });

            const saved = await user.save();
            res.status(201).json({ message: 'User created', data: saved });
        } catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    usersIdRoute.get(async function (req, res) {
        try {
            const selectObj = (() => {
                if (req.query && req.query.select !== undefined) {
                    try { return JSON.parse(req.query.select); } catch (e) {
                        return { __parse_error: e.message };
                    }
                }
                return undefined;
            })();
            if (selectObj && selectObj.__parse_error) {
                return res.status(400).json({ message: 'Invalid JSON for select: ' + selectObj.__parse_error, data: {} });
            }

            const user = await User.findById(req.params.id).select(selectObj || undefined);
            if (!user) {
                return res.status(404).json({ message: 'User not found', data: {} });
            }
            res.json({ message: 'OK', data: user });
        }
        catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    usersIdRoute.put(async function (req, res) {
        try {
            const { name, email, pendingTasks } = req.body;
            if (!name || !email) {
                return res.status(400).json({ message: 'Name and email are required', data: {} });
            }
            //if email is not a valid email (doesn't contain @ and .), return 400
            if (!email.includes('@') || !email.includes('.')) {
                return res.status(400).json({ message: 'Invalid email', data: {} });
            }
            //multiple users cannot have the same email
            const existingUser = await User.findOne({ email });
            if (existingUser && existingUser._id.toString() !== req.params.id) {
                return res.status(400).json({ message: 'User with this email already exists', data: {} });
            }

            const currentUser = await User.findById(req.params.id);
            if (!currentUser) {
                return res.status(404).json({ message: 'User not found', data: {} });
            }

            const userId = req.params.id;
            const oldPending = Array.isArray(currentUser.pendingTasks) ? currentUser.pendingTasks.map(String) : [];
            
            // Replace entire resource - use default [] if pendingTasks not provided
            const newPendingRaw = pendingTasks !== undefined 
                ? (Array.isArray(pendingTasks) ? pendingTasks.map(String) : [])
                : []; // default empty array
            const newPending = [...new Set(newPendingRaw)]; // Remove duplicates

            const toAdd = newPending; //need to add all new pending tasks, not just the ones that are not already in the user's pendingTasks array
            const toRemove = oldPending.filter(id => !newPending.includes(id));

            // validate additions are not already completed
            if (toAdd.length > 0) {
                const conflicts = await Task.find({ _id: { $in: toAdd }, assignedUser: { $ne: '' , $nin: [userId] } });
                const alreadyCompleted = await Task.find({ _id: { $in: toAdd }, completed: true });
                if (alreadyCompleted.length > 0) {
                    return res.status(400).json({ message: 'Some tasks are already completed', data: {} });
                }
                
                if (conflicts.length > 0) {
                    //need to delete the tasks from old users's pendingTasks array
                    //return res.status(400).json({ message: 'Some tasks are already assigned to another user', data: {} });
                    for (const conflict of conflicts) {
                        const oldUser = await User.findById(conflict.assignedUser);
                        //need to delete the task from old user's pendingTasks array
                        oldUser.pendingTasks = oldUser.pendingTasks.filter(id => id !== conflict._id.toString());
                        await oldUser.save();
                    }
                }
                
            }

            if (toRemove.length > 0) {
                await Task.updateMany(
                    { _id: { $in: toRemove }, assignedUser: userId },
                    { $set: { assignedUser: '', assignedUserName: 'unassigned' } }
                );
            }

            if (toAdd.length > 0) {
                await Task.updateMany(
                    { _id: { $in: toAdd } },
                    { $set: { assignedUser: userId, assignedUserName: name, completed: false } }
                );
            }

            const user = await User.findByIdAndUpdate(userId, { name, email, pendingTasks: newPending }, { new: true, setDefaultsOnInsert: true });
            return res.json({ message: 'User updated', data: user });
        }
        catch (err) {
            return res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    usersIdRoute.delete(async function (req, res) {
        try {
            const user = await User.findByIdAndDelete(req.params.id);
            if (!user) {
                return res.status(404).json({ message: 'User not found', data: {} });
            }
            //need to unassign the tasks from the user's pendingTasks array
            await Task.updateMany({ assignedUser: String(req.params.id) }, { $set: { assignedUser: '', assignedUserName: 'unassigned' } });
            res.status(204).json({ message: 'User deleted', data: {} });
        }
        catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    return usersRouter;
}