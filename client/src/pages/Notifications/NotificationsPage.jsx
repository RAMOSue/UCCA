import React, { useEffect, useState, useContext } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import PageLayout from "../../components/layout/PageLayout";
import { UserContext } from "../../../context/userContext";
import { SidebarContext } from "../../../context/SidebarContext";
import notificationService from "../../services/notifications";
import { Trash2, CheckCheck, Loader, AlertCircle, Bell, User } from "lucide-react";
import toast from "react-hot-toast";

export default function NotificationsPage() {
  const { user } = useContext(UserContext);
  const { setSidebarOpen } = useContext(SidebarContext);
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState([]);
  const [filteredNotifications, setFilteredNotifications] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedFilter, setSelectedFilter] = useState("all");
  const [profilePics, setProfilePics] = useState({}); // Cache profile pictures

  // Ensure sidebar is open when viewing notifications
  useEffect(() => {
    setSidebarOpen(true);
  }, [setSidebarOpen]);

  useEffect(() => {
    fetchAllNotifications();
    const interval = setInterval(fetchAllNotifications, 30000);
    return () => clearInterval(interval);
  }, [user]);

  useEffect(() => {
    applyFilters();
  }, [notifications, selectedFilter]);

  // Fetch profile pictures for users in notifications
  const fetchProfilePic = async (userId) => {
    // Return cached pic if available
    if (profilePics[userId]) {
      return profilePics[userId];
    }

    try {
      const { data } = await axios.get(`/api/profiles/${userId}`, {
        withCredentials: true,
      });
      
      const picUrl = data?.profile_pic_url || null;
      setProfilePics((prev) => ({
        ...prev,
        [userId]: picUrl,
      }));
      return picUrl;
    } catch (err) {
      console.warn(`Failed to fetch profile pic for user ${userId}:`, err);
      setProfilePics((prev) => ({
        ...prev,
        [userId]: null, // Cache as null to avoid repeated requests
      }));
      return null;
    }
  };

  const fetchAllNotifications = async () => {
    try {
      setIsLoading(true);
      const data = await notificationService.getNotifications();

      const filtered = Array.isArray(data)
        ? data.filter((n) => {
            if (!n || !n.message) return false;
            if (user?.role === "staff" && (n.type === "add_to_cart" || n.type === "cart_added")) {
              return false;
            }
            return true;
          })
        : [];

      setNotifications(filtered);

      // Fetch profile pictures for all users in notifications
      filtered.forEach((n) => {
        if (n.data?.borrowerId) {
          fetchProfilePic(n.data.borrowerId);
        }
      });
    } catch (err) {
      toast.error("Failed to load notifications");
    } finally {
      setIsLoading(false);
    }
  };

  const applyFilters = () => {
    let filtered = [...notifications];

    if (selectedFilter === "unread") {
      filtered = filtered.filter((n) => !n.is_read);
    } else if (selectedFilter === "read") {
      filtered = filtered.filter((n) => n.is_read);
    }

    // sort newest first
    filtered.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    setFilteredNotifications(filtered);
  };

  const handleMarkAsRead = async (id) => {
    await notificationService.markAsRead(id);
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
    );
  };

  const handleMarkAllAsRead = async () => {
    const success = await notificationService.markAllAsRead();
    if (success) {
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      toast.success("All marked as read");
    }
  };

  const handleDelete = async (id) => {
    await notificationService.deleteNotification(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const handleNotificationClick = (notification) => {
    handleMarkAsRead(notification.id);

    if (notification.data?.requestId) {
      navigate(`/staff/manage-requests?openRequestId=${notification.data.requestId}`);
    } else if (notification.data?.url) {
      navigate(notification.data.url);
    }
  };

  const getTimeAgo = (date) => {
    const parsed = new Date(date);
    if (isNaN(parsed)) return "just now";
    const diff = Math.floor((Date.now() - parsed) / 1000);

    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  };

  const formatMessage = (notification) => {
    if (!notification) return "";
    if (notification.type === "return_approved") {
      return (notification.message || "").replace(
        /^A borrower wants to return:\s*/i,
        "Successfully returned: "
      );
    }
    return notification.message;
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const today = new Date().toDateString();
  const todayNotifs = filteredNotifications.filter(
    (n) => new Date(n.created_at).toDateString() === today
  );
  const earlierNotifs = filteredNotifications.filter(
    (n) => new Date(n.created_at).toDateString() !== today
  );

  return (
    <PageLayout>
      <div className="max-w-2xl mx-auto">

        {/* HEADER */}
        <div className="flex items-center justify-between px-2 py-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
              <Bell className="w-5 h-5 text-gray-600 dark:text-gray-400" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
                Notifications
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {notifications.length} total
                {unreadCount > 0 && ` • ${unreadCount} unread`}
              </p>
            </div>
          </div>

          {unreadCount > 0 && (
            <button
              onClick={handleMarkAllAsRead}
              className="text-sm text-blue-600 dark:text-blue-400 hover:underline dark:hover:text-blue-300 flex items-center gap-1 transition-colors"
            >
              <CheckCheck className="w-4 h-4" />
              Mark all as read
            </button>
          )}
        </div>

        {/* TABS */}
        <div className="flex gap-6 px-2 border-b border-gray-200 dark:border-gray-700 text-sm">
          {["all", "unread"].map((type) => (
            <button
              key={type}
              onClick={() => setSelectedFilter(type)}
              className={`pb-2 transition-colors ${
                selectedFilter === type
                  ? "text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 font-medium"
                  : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
              }`}
            >
              {type === "all"
                ? "All"
                : type === "unread"
                ? `Unread ${unreadCount > 0 ? `(${unreadCount})` : ""}`
                : "Read"}
            </button>
          ))}
        </div>

        {/* CONTENT */}
        {isLoading ? (
          <div className="text-center py-10">
            <Loader className="w-6 h-6 animate-spin mx-auto mb-2 text-gray-500 dark:text-gray-400" />
            <p className="text-sm text-gray-500 dark:text-gray-400">Loading...</p>
          </div>
        ) : filteredNotifications.length === 0 ? (
          <div className="text-center py-10">
            <AlertCircle className="w-10 h-10 mx-auto text-gray-400 dark:text-gray-600 mb-2" />
            <p className="text-gray-500 dark:text-gray-400 text-sm">
              No {selectedFilter} notifications
            </p>
          </div>
        ) : (
          <div>

            {/* TODAY */}
            {todayNotifs.length > 0 && (
              <>
                <div className="px-2 py-2 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">
                  Today
                </div>

                {todayNotifs.map((notification) => (
                  <NotificationRow
                    key={notification.id}
                    notification={notification}
                    onClick={handleNotificationClick}
                    onDelete={handleDelete}
                    timeAgo={getTimeAgo}
                    formatMessage={formatMessage}
                    profilePic={profilePics[notification.data?.borrowerId]}
                  />
                ))}
              </>
            )}

            {/* EARLIER */}
            {earlierNotifs.length > 0 && (
              <>
                <div className="px-2 py-2 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">
                  Earlier
                </div>

                {earlierNotifs.map((notification) => (
                  <NotificationRow
                    key={notification.id}
                    notification={notification}
                    onClick={handleNotificationClick}
                    onDelete={handleDelete}
                    timeAgo={getTimeAgo}
                    formatMessage={formatMessage}
                    profilePic={profilePics[notification.data?.borrowerId]}
                  />
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}

/* 🔹 Clean Row Component */
const NotificationRow = ({ notification, onClick, onDelete, timeAgo, formatMessage, profilePic }) => {
  return (
    <div
      onClick={() => onClick(notification)}
      className={`flex gap-3 px-3 py-3 hover:bg-gray-100 dark:hover:bg-gray-900 cursor-pointer border-b border-gray-200 dark:border-gray-700 transition-colors ${
        !notification.is_read ? "bg-blue-50 dark:bg-blue-900/20" : ""
      }`}
    >
      {/* Avatar */}
      <div className="w-10 h-10 rounded-full bg-gray-300 dark:bg-gray-600 flex-shrink-0 overflow-hidden flex items-center justify-center">
        {profilePic ? (
          <img
            src={profilePic}
            alt="User"
            className="w-full h-full object-cover"
          />
        ) : (
          <User className="w-5 h-5 text-gray-500 dark:text-gray-400" />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <p className="text-sm font-semibold text-gray-800 dark:text-white">
              {notification.data?.borrowerName || "User"}
            </p>
            <p className="text-sm text-gray-700 dark:text-gray-300 mt-0.5">
              {formatMessage(notification)}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {timeAgo(notification.created_at)}
            </p>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete(notification.id);
          }}
          className="p-1 text-gray-400 dark:text-gray-500 hover:text-red-500 dark:hover:text-red-400 transition-colors"
          title="Delete notification"
        >
          <Trash2 className="w-4 h-4" />
        </button>

        {!notification.is_read && (
          <div className="w-2 h-2 bg-blue-500 dark:bg-blue-400 rounded-full flex-shrink-0"></div>
        )}
      </div>
    </div>
  );
};