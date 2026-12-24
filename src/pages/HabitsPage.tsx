import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import type { Habit } from '../types';

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function nameKey(value: string): string {
  return cleanName(value).toLocaleLowerCase('zh-CN');
}

export default function HabitsPage() {
  const { habits, setHabits } = useTimebook();
  const [newName, setNewName] = useState('');
  const [addError, setAddError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editError, setEditError] = useState('');

  function hasDuplicate(name: string, excludedId?: string): boolean {
    const target = nameKey(name);
    return habits.some(
      (habit) => habit.id !== excludedId && nameKey(habit.name) === target,
    );
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = cleanName(newName);

    if (!cleaned) {
      setAddError('名称不能为空');
      return;
    }

    if (hasDuplicate(cleaned)) {
      setAddError('已有同名事项');
      return;
    }

    const habit: Habit = {
      id: createId(),
      name: cleaned,
      createdAt: new Date().toISOString(),
    };

    setHabits((current) => [...current, habit]);
    setNewName('');
    setAddError('');
  }

  function startEditing(habit: Habit) {
    setEditingId(habit.id);
    setEditingName(habit.name);
    setEditError('');
  }

  function cancelEditing() {
    setEditingId(null);
    setEditingName('');
    setEditError('');
  }

  function saveEditing(event: FormEvent<HTMLFormElement>, habitId: string) {
    event.preventDefault();
    const cleaned = cleanName(editingName);

    if (!cleaned) {
      setEditError('名称不能为空');
      return;
    }

    if (hasDuplicate(cleaned, habitId)) {
      setEditError('已有同名事项');
      return;
    }

    setHabits((current) =>
      current.map((habit) =>
        habit.id === habitId ? { ...habit, name: cleaned } : habit,
      ),
    );
    cancelEditing();
  }

  function deleteHabit(habit: Habit) {
    const confirmed = window.confirm(
      `确定删除常做事项“${habit.name}”吗？已有记录不会受影响。`,
    );
    if (!confirmed) return;

    setHabits((current) => current.filter((item) => item.id !== habit.id));
    if (editingId === habit.id) {
      cancelEditing();
    }
  }

  return (
    <section aria-labelledby="habits-title">
      <div className="page-heading page-heading--with-action">
        <div>
          <p className="eyebrow">常用选项</p>
          <h1 id="habits-title">常做事项</h1>
          <p className="page-intro">
            把经常记录的事情放在这里，计时时就能直接选择。
          </p>
        </div>
        <Link className="button button--secondary" to="/">
          返回计时
        </Link>
      </div>

      <form className="card add-habit" onSubmit={handleAdd} noValidate>
        <div className="field add-habit__field">
          <label htmlFor="new-habit">新增常做事项</label>
          <input
            id="new-habit"
            type="text"
            value={newName}
            maxLength={80}
            placeholder="例如：写周报、阅读、锻炼"
            autoComplete="off"
            onChange={(event) => {
              setNewName(event.target.value);
              setAddError('');
            }}
            aria-invalid={addError !== ''}
            aria-describedby={addError ? 'add-error' : undefined}
          />
        </div>
        <button className="button button--primary" type="submit">
          添加
        </button>
        {addError && (
          <p id="add-error" className="form-error add-habit__error" role="alert">
            {addError}
          </p>
        )}
      </form>

      <div className="section-heading">
        <h2>已保存的事项</h2>
        <span className="count-label">{habits.length} 项</span>
      </div>

      {habits.length === 0 ? (
        <div className="empty-state">
          <p>还没有常做事项</p>
          <span>在上方输入名称，添加第一项。</span>
        </div>
      ) : (
        <ul className="habit-list">
          {habits.map((habit) => (
            <li className="habit-row" key={habit.id}>
              {editingId === habit.id ? (
                <form
                  className="habit-edit"
                  onSubmit={(event) => saveEditing(event, habit.id)}
                  noValidate
                >
                  <div className="habit-edit__main">
                    <label className="sr-only" htmlFor={`edit-${habit.id}`}>
                      编辑“{habit.name}”
                    </label>
                    <input
                      id={`edit-${habit.id}`}
                      type="text"
                      value={editingName}
                      maxLength={80}
                      autoFocus
                      onChange={(event) => {
                        setEditingName(event.target.value);
                        setEditError('');
                      }}
                      aria-invalid={editError !== ''}
                      aria-describedby={
                        editError ? `edit-error-${habit.id}` : undefined
                      }
                    />
                    {editError && (
                      <p
                        id={`edit-error-${habit.id}`}
                        className="form-error"
                        role="alert"
                      >
                        {editError}
                      </p>
                    )}
                  </div>
                  <div className="habit-row__actions">
                    <button
                      className="button button--primary button--small"
                      type="submit"
                    >
                      保存
                    </button>
                    <button
                      className="button button--ghost button--small"
                      type="button"
                      onClick={cancelEditing}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <span className="habit-row__name">{habit.name}</span>
                  <div className="habit-row__actions">
                    <button
                      className="button button--ghost button--small"
                      type="button"
                      onClick={() => startEditing(habit)}
                    >
                      编辑
                    </button>
                    <button
                      className="button button--danger button--small"
                      type="button"
                      onClick={() => deleteHabit(habit)}
                    >
                      删除
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
