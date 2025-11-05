module.exports = function (router) {
    const express = require('express');
    const mongoose = require('mongoose');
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
            const { name, description, deadline, completed, assignedUser, assignedUserName } = req.body;
            if (!name || !deadline) {
                return res.status(400).json({ message: 'Name and deadline are required', data: {} });
            }
            
            // Build task data, only including provided fields to preserve defaults
            const taskData = {
                name,
                description: description !== undefined ? description : '',
                deadline,
                dateCreated: new Date()
            };
            // Only set completed if explicitly provided and not null, otherwise use default false
            if (completed !== undefined && completed !== null) {
                // Properly parse boolean - handle string 'true'/'false' and actual booleans
                if (typeof completed === 'string') {
                    taskData.completed = completed.toLowerCase() === 'true';
                } else {
                    taskData.completed = Boolean(completed);
                }
            } else {
                taskData.completed = false; // Explicitly set default
            }
        
            if (assignedUser !== undefined && assignedUser !== '') {
                if (!mongoose.isValidObjectId(assignedUser)) {
                    return res.status(400).json({ message: 'Invalid assigned user ID', data: {} });
                }
                taskData.assignedUser = assignedUser;
                const user = await User.findById(assignedUser);
                if (!user) {
                    return res.status(400).json({ message: 'Assigned user not found', data: {} });
                }
                if (assignedUserName !== undefined && user.name !== assignedUserName) {
                    return res.status(400).json({ message: 'Assigned user name does not match', data: {} });
                }
                taskData.assignedUserName = user.name;
            }
            
            const task = new Task(taskData);
            const saved = await task.save();
            // add to user's pendingTasks only if assigned and the SAVED task is not completed
            // $addToSet automatically prevents duplicates
            if (saved.assignedUser !== "" && saved.completed === false) {
                // Use $addToSet to prevent duplicates - silently succeeds if already present
                await User.updateOne(
                    { _id: saved.assignedUser },
                    { $addToSet: { pendingTasks: String(saved._id) } }
                );
            }

            return res.status(201).json({ message: 'Task created', data: saved });
        } catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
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
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    tasksIdRoute.put(async function (req, res) {
        try {
            const { name, description, deadline, completed, assignedUser, assignedUserName } = req.body;
            const old_task = await Task.findById(req.params.id);
            if (!old_task) {
                return res.status(404).json({ message: 'Task not found', data: {} });
            }
            
            // Validate required fields
            if (!name || !deadline) {
                return res.status(400).json({ message: 'Name and deadline are required', data: {} });
            }
            
            //delete the task from the old user's pendingTasks array
            if (old_task.assignedUser !== "") {
                await User.findByIdAndUpdate(
                    old_task.assignedUser,
                    { $pull: { pendingTasks: String(old_task._id) } },
                    { new: false }
                );
            }
            
            // Build complete replacement object - use defaults if fields not provided
            const updateData = {
                name: name,
                description: description !== undefined ? description : '', // default ''
                deadline: deadline,
                completed: completed !== undefined && completed !== null 
                    ? (typeof completed === 'string' ? completed.toLowerCase() === 'true' : Boolean(completed))
                    : false, // default false
                assignedUser: assignedUser !== undefined ? assignedUser : '', // default ''
                assignedUserName: assignedUserName !== undefined ? assignedUserName : 'unassigned' // will be set below if assignedUser is provided
            };
            
            // If assignedUser is provided, validate and set assignedUserName
            if (assignedUser !== undefined && assignedUser !== '') {
                if (!mongoose.isValidObjectId(assignedUser)) {
                    return res.status(400).json({ message: 'Invalid assigned user ID', data: {} });
                }
                const user = await User.findById(assignedUser);
                if (!user) {
                    return res.status(400).json({ message: 'Assigned user not found', data: {} });
                }
                if (assignedUserName !== undefined && user.name !== assignedUserName) {
                    return res.status(400).json({ message: 'Assigned user name does not match', data: {} });
                }
                updateData.assignedUserName = user.name;
            }
            
            const new_task = await Task.findByIdAndUpdate(req.params.id, updateData, { new: true });
            //need to update the user's pendingTasks array
            if (new_task.assignedUser !== "" && new_task.completed === false) {
                const result = await User.updateOne(
                    { _id: new_task.assignedUser, pendingTasks: { $ne: String(new_task._id) } },
                    { $addToSet: { pendingTasks: String(new_task._id) } }
                );
                if (result.matchedCount === 0) {
                    const userExists = await User.exists({ _id: new_task.assignedUser });
                    if (!userExists) {
                        return res.status(404).json({ message: 'User not found', data: {} });
                    }
                    return res.status(400).json({ message: 'Task already in user\'s pendingTasks', data: {} });
                }
            }
            return res.json({ message: 'Task updated', data: new_task });
        }
        catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    tasksIdRoute.delete(async function (req, res) {
        try {
            const task = await Task.findByIdAndDelete(req.params.id);

            if (!task) {
                return res.status(404).json({ message: 'Task not found', data: {} });
            }
            
            //need to remove the task from the user's pendingTasks array
            if (task.assignedUser !== "") {
                await User.findByIdAndUpdate(
                    task.assignedUser,
                    { $pull: { pendingTasks: String(task._id) } },
                    { new: false }
                );
            }
            res.status(204).json({ message: 'Task deleted', data: {} });
        }
        catch (err) {
            res.status(500).json({ message: 'Server error', data: {} });
        }
    });

    return tasksRouter;
}