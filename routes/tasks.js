module.exports = function (router) {
    const express = require('express');
    const Task = require('../models/task');
    const User = require('../models/user');

    // Create a new router for this module to avoid conflicts
    const tasksRouter = express.Router();

    // Mounted under /api/tasks in routes/index.js, so use collection root here
    const tasksRoute = tasksRouter.route('/');
    const tasksIdRoute = tasksRouter.route('/:id');

    // GET /api/tasks -> list all tasks with query params
    tasksRoute.get(async function (req, res) {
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
        const limit = req.query.limit !== undefined ? parseInt(req.query.limit, 10) : 100; // default 100 for tasks
        const count = req.query.count !== undefined ? String(req.query.count).toLowerCase() === 'true' : false;

        if (req.query.skip !== undefined && Number.isNaN(skip)) {
            return res.status(400).json({ message: 'Invalid skip value', data: {} });
        }
        if (req.query.limit !== undefined && Number.isNaN(limit)) {
            return res.status(400).json({ message: 'Invalid limit value', data: {} });
        }

        try {
            if (count) {
                const total = await Task.countDocuments(whereObj || {});
                return res.json({ message: 'OK', data: total });
            }

            let query = Task.find(whereObj || {});
            if (sortObj) query = query.sort(sortObj);
            if (selectObj) query = query.select(selectObj);
            if (typeof skip === 'number') query = query.skip(skip);
            query = query.limit(limit); // limit defaults to 100 for tasks

            const tasks = await query.exec();
            res.json({ message: 'OK', data: tasks });
        } catch (err) {
            res.status(500).json({ message: 'Error getting tasks', data: {} });
        }
    });

    // POST /api/tasks -> create a new task
    tasksRoute.post(async function (req, res) {
        try {
            const { name, description, deadline, completed, dueDate, assignedUser, assignedUserName } = req.body;
            if (!name || !deadline) {
                return res.status(400).json({ message: 'Name and deadline are required', data: {} });
            }
            
            const task = new Task({ name, description, deadline, completed, dueDate, assignedUser, assignedUserName, dateCreated: new Date() });
            const saved = await task.save();
            // add to user's pendingTasks only if assigned and the SAVED task is not completed
            if (assignedUser !== "" && saved.completed === false) {
                const updated = await User.findByIdAndUpdate(
                    assignedUser,
                    { $addToSet: { pendingTasks: String(saved._id) } },
                    { new: false }
                );
                if (!updated) {
                    return res.status(404).json({ message: 'User not found', data: {} });
                }
            }

            res.status(201).json({ message: 'Task created', data: saved });
        } catch (err) {
            res.status(400).json({ message: 'Error creating task', data: {} });
        }
    });

    tasksIdRoute.get(async function (req, res) {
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

            const task = await Task.findById(req.params.id).select(selectObj || undefined);
            if (!task) {
                return res.status(404).json({ message: 'Task not found', data: {} });
            }
            res.json({ message: 'OK', data: task });
        }
        catch (err) {
            res.status(404).json({ message: 'Task not found', data: {} });
        }
    });

    tasksIdRoute.put(async function (req, res) {
        try {
            const { name, description, deadline, completed, dueDate, assignedUser, assignedUserName } = req.body;
            const old_task = await Task.findById(req.params.id);
            //delete the task from the old user's pendingTasks array
            if (old_task.assignedUser !== "") {
                await User.findByIdAndUpdate(
                    old_task.assignedUser,
                    { $pull: { pendingTasks: String(old_task._id) } },
                    { new: false }
                );
            }
            const new_task = await Task.findByIdAndUpdate(req.params.id, { name, description, deadline, completed, dueDate, assignedUser, assignedUserName }, { new: true });
            //need to update the user's pendingTasks array
            if (new_task.assignedUser !== "" && new_task.completed === false) {
                const updated = await User.findByIdAndUpdate(
                    new_task.assignedUser,
                    { $addToSet: { pendingTasks: String(new_task._id) } },
                    { new: false }
                );
                if (!updated) {
                    return res.status(404).json({ message: 'User not found', data: {} });
                }
            }
            res.json({ message: 'Task updated', data: new_task });
        }
        catch (err) {
            res.status(404).json({ message: 'Task not found', data: {} });
        }
    });

    tasksIdRoute.delete(async function (req, res) {
        try {
            const task = await Task.findByIdAndDelete(req.params.id);
            
            //need to remove the task from the user's pendingTasks array
            if (task.assignedUser !== "") {
                await User.findByIdAndUpdate(
                    task.assignedUser,
                    { $pull: { pendingTasks: String(task._id) } },
                    { new: false }
                );
            }
            res.json({ message: 'Task deleted', data: {} });
        }
        catch (err) {
            res.status(404).json({ message: 'Task not found', data: {} });
        }
    });

    return tasksRouter;
}